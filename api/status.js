import { gh } from './_gh.js';

// Ambil baris penyebab gagal dari log GitHub Actions
function pickError(log) {
  const lines = log
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, '').replace(/(file:\/\/)?\/home\/runner\/work\/[^/]+\/[^/]+\//g, ''));

  let found = [];
  // Gradle menulis penjelasannya setelah "* What went wrong:"
  const start = lines.findIndex((l) => l.startsWith('* What went wrong:'));
  if (start >= 0) {
    for (const l of lines.slice(start + 1)) {
      if (l.startsWith('* ') || found.length >= 8) break;
      if (l.trim()) found.push(l);
    }
  }
  // Error compiler (Kotlin, Java, resource) lebih spesifik, taruh di depan
  const code = lines.filter((l) => /^e: |\.(java|kt|xml):\d+.*error:|^ERROR:/.test(l));
  found = [...new Set([...code.slice(0, 5), ...found])];

  if (!found.length) {
    found = lines.filter((l) => l.startsWith('##[error]')).map((l) => l.slice(9)).slice(-5);
  }
  return found.join('\n').slice(0, 1200);
}

async function failReason(runId) {
  try {
    const jobs = (await (await gh(`/actions/runs/${runId}/jobs`)).json()).jobs || [];
    const job = jobs.find((j) => j.conclusion === 'failure');
    if (!job) return '';
    const res = await gh(`/actions/jobs/${job.id}/logs`);
    return res.ok ? pickError(await res.text()) : '';
  } catch {
    return '';
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const id = String(req.query.id || '');
  if (!/^[a-z0-9]{6,24}$/.test(id)) return res.status(400).json({ error: 'id tidak valid' });

  try {
    // 1) Sudah ada release? berarti APK siap
    const rel = await gh(`/releases/tags/build-${id}`);
    if (rel.ok) {
      const a = (await rel.json()).assets?.[0];
      if (a) return res.json({ state: 'done', apk: a.browser_download_url, name: a.name, size: a.size });
    }

    // 2) Cari run workflow untuk upload ini
    const runs = (await (await gh(`/actions/runs?branch=builds&per_page=30`)).json()).workflow_runs || [];
    const run = runs.find((r) => r.display_title === `upload ${id}`);

    if (!run) return res.json({ state: 'queued' });
    if (run.status === 'completed' && run.conclusion !== 'success')
      return res.json({ state: 'failed', error: await failReason(run.id) });
    if (run.status === 'in_progress' || run.status === 'completed')
      return res.json({ state: 'building' });
    return res.json({ state: 'queued' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
