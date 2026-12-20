export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  const repo = process.env.BLOG_REPO || 'aidenalkan11-sudo/lumora';
  const branch = 'main';
  const token = process.env.GITHUB_TOKEN;
  const adminToken = process.env.WAITLIST_ADMIN_TOKEN || process.env.AGENT_BLOG_TOKEN;
  const admin = ['GET', 'PATCH', 'DELETE'].includes(req.method);
  if (!token) return res.status(500).json({ error: 'GITHUB_TOKEN is not configured' });
  if (admin && (!adminToken || req.headers.authorization !== `Bearer ${adminToken}`)) return res.status(401).json({ error: 'Unauthorized' });
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const readStore = async () => {
    const r = await fetch(`https://api.github.com/repos/${repo}/contents/data/waitlist.json?ref=${branch}`, { headers });
    if (r.status === 404) return { entries: [], sha: null };
    if (!r.ok) throw new Error('Could not read waitlist store');
    const data = await r.json();
    return { entries: JSON.parse(Buffer.from(data.content.replace(/\\n/g, ''), 'base64').toString('utf8')), sha: data.sha };
  };
  const writeStore = async (entries, sha) => {
    const body = { message: 'Update waitlist client records', content: Buffer.from(JSON.stringify(entries, null, 2)).toString('base64'), branch };
    if (sha) body.sha = sha;
    const r = await fetch(`https://api.github.com/repos/${repo}/contents/data/waitlist.json`, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('Could not save waitlist changes');
  };
  try {
    if (req.method === 'POST') {
      const b = req.body || {};
      for (const key of ['name','businessName']) if (!String(b[key] || '').trim()) return res.status(400).json({ error: `Missing ${key}` });
      const preference = ['text','email','phone'].includes(String(b.contactPreference || 'text')) ? String(b.contactPreference || 'text') : 'text';
      if (preference !== 'email' && !String(b.phone || '').trim()) return res.status(400).json({ error: 'A phone number is required for your selected contact method' });
      if (preference === 'email' && !String(b.email || '').trim()) return res.status(400).json({ error: 'An email address is required for email contact' });
      if (String(b.website || '').trim()) return res.status(400).json({ error: 'Invalid submission' });
      const { entries, sha } = await readStore();
      const clean = (v, n) => String(v || '').trim().slice(0, n);
      entries.unshift({ id: crypto.randomUUID(), submittedAt: new Date().toISOString(), name: clean(b.name,120), businessName: clean(b.businessName,160), industry: clean(b.industry,80), callHandling: clean(b.callHandling,80), bestTime: clean(b.bestTime,40), contactPreference: preference, phone: clean(b.phone,50), email: clean(b.email,160), checked: false, notes: clean(b.notes,4000), source: { utm_source: clean(b.utm_source,100), utm_medium: clean(b.utm_medium,100), utm_campaign: clean(b.utm_campaign,200), utm_content: clean(b.utm_content,200), landingPage: clean(b.landingPage,300) }, eventId: clean(b.eventId,64) });
      await writeStore(entries, sha);

      // Send a Telegram alert after the lead is safely saved. Notification failures
      // must not make a successful form submission appear to fail.
      const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
      const telegramChatId = process.env.TELEGRAM_CHAT_ID;
      if (telegramToken && telegramChatId) {
        const lead = entries[0];
        const message = [
          'New Lumora website enquiry',
          '',
          `Name: ${lead.name}`,
          `Business: ${lead.businessName}`,
          lead.industry ? `Industry: ${lead.industry}` : '',
          lead.callHandling ? `Missed calls now: ${lead.callHandling}` : '',
          `Phone: ${lead.phone || 'Not provided'}`,
          lead.bestTime ? `Best time to call: ${lead.bestTime}` : '',
          `Email: ${lead.email || 'Not provided'}`,
          lead.notes ? `Details: ${lead.notes}` : '',
          lead.source && lead.source.utm_source ? `Source: ${[lead.source.utm_source, lead.source.utm_campaign, lead.source.utm_content].filter(Boolean).join(' / ')}` : 'Source: direct or unknown'
        ].filter(Boolean).join('\n').slice(0, 4000);
        try {
          const telegramResponse = await fetch(`https://api.telegram.org/bot${telegramToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: telegramChatId, text: message })
          });
          if (!telegramResponse.ok) {
            console.error('Telegram notification failed:', await telegramResponse.text());
          }
        } catch (telegramError) {
          console.error('Telegram notification failed:', telegramError);
        }
      } else {
        console.warn('Telegram notification skipped: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing');
      }

      return res.status(201).json({ success: true });
    }
    if (req.method === 'GET') {
      const { entries } = await readStore();
      return res.status(200).json(entries);
    }
    if (req.method === 'PATCH') {
      const b = req.body || {};
      if (!b.id || (typeof b.checked !== 'boolean' && typeof b.notes !== 'string')) return res.status(400).json({ error: 'Provide an id and a checked or notes value' });
      if (typeof b.notes === 'string' && b.notes.length > 4000) return res.status(400).json({ error: 'Notes must be 4000 characters or fewer' });
      const { entries, sha } = await readStore();
      const entry = entries.find(x => x.id === String(b.id));
      if (!entry) return res.status(404).json({ error: 'Client not found' });
      if (typeof b.checked === 'boolean') entry.checked = b.checked;
      if (typeof b.notes === 'string') entry.notes = b.notes;
      await writeStore(entries, sha);
      return res.status(200).json({ success: true });
    }
    if (req.method === 'DELETE') {
      const b = req.body || {};
      if (!b.id) return res.status(400).json({ error: 'Client id is required' });
      const { entries, sha } = await readStore();
      const next = entries.filter(x => x.id !== String(b.id));
      if (next.length === entries.length) return res.status(404).json({ error: 'Client not found' });
      await writeStore(next, sha);
      return res.status(200).json({ success: true });
    }
    res.setHeader('Allow','GET, POST, PATCH, DELETE, OPTIONS');
    return res.status(405).json({ error:'Method not allowed' });
  } catch (e) { console.error(e); return res.status(500).json({ error:e.message || 'Server error' }); }
}