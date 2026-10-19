// Keep the generated URLs compatible with existing desktop clients.
export function normalizeHysteriaUrl(url) {
  const ignored = [];
  if (url.protocol !== 'hysteria2:') return ignored;
  const params = url.searchParams;
  if (params.has('peer')) {
    if (!params.get('sni')) params.set('sni', params.get('peer'));
    params.delete('peer');
  }
  for (const name of ['fastopen', 'upmbps', 'downmbps', 'keepalive']) {
    if (!params.has(name)) continue;
    if (!params.getAll(name).every(value => name === 'fastopen' ? ['0', '1', 'true', 'false'].includes(value)
      : /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) && Number(value) >= 0)) {
      throw new Error('Invalid Hysteria tuning option');
    }
    params.delete(name); ignored.push(name);
  }
  return ignored;
}

export function parseProxyLines(text, protocol = 'socks5') {
  const nodes = [], ignored = new Set();
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  if (lines.length > 1000) throw new Error('每次最多导入 1000 条节点，请分批添加。');
  for (const [index, line] of lines.entries()) {
    try {
      const [source, ...comments] = line.split(/\s+#\s*/);
      let address = source.trim(), username = '', password = '';
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
        const parts = address.split(':');
        if (!address.includes('@') && parts.length >= 4 && /^\d+$/.test(parts[1])) {
          username = parts[2]; password = parts.slice(3).join(':'); address = `${parts[0]}:${parts[1]}`;
        }
        address = `${protocol}://${address}`;
      }
      const url = new URL(address.replace(/^hy2:\/\//i, 'hysteria2://'));
      if (!['socks5:', 'socks5h:', 'http:', 'https:', 'hysteria2:'].includes(url.protocol) || !url.hostname) throw new Error();
      const fragment = url.hash ? decodeURIComponent(url.hash.slice(1)) : '';
      normalizeHysteriaUrl(url).forEach(name => ignored.add(name));
      if (url.username || url.password) {
        if (url.protocol === 'hysteria2:') password = decodeURIComponent(url.username) + (url.password ? ':' + decodeURIComponent(url.password) : '');
        else { username = decodeURIComponent(url.username); password = decodeURIComponent(url.password); }
      }
      url.username = ''; url.password = ''; url.hash = '';
      const label = fragment || (comments.join(' ').match(/country\s*=\s*([a-z]{2})/i) || [])[1] || url.hostname;
      nodes.push({ id: crypto.randomUUID(), label, endpoint: url.toString(), username, password });
    } catch { throw new Error(`第 ${index + 1} 行节点格式有误，请检查协议、地址、端口和参数。`); }
  }
  if (!nodes.length) throw new Error('没有可导入的节点。');
  return { nodes, ignored: [...ignored] };
}
