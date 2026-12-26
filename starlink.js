(() => {
  'use strict';
  const badge = document.querySelector('[data-internet]');
  const detail = document.querySelector('[data-starlink-detail]');
  const retry = document.querySelector('[data-starlink-check]');
  if (!badge || !detail || !retry) return;
  const providers = [
    {name:'IP.SB', url:'https://api.ip.sb/geoip', parse: data => ({
      asn:data.asn, org:data.asn_organization || data.isp || data.organization,
    })},
    {name:'IPinfo', url:'https://ipinfo.io/json', parse: data => ({
      asn:String(data.org || '').match(/^AS(\d+)\b/i)?.[1], org:String(data.org || '').replace(/^AS\d+\s*/i,''),
    })},
  ];
  const starlinkASN = 14593;
  let generation = 0;
  let busy = false;
  let lastCheck = 0;
  let lastResult = 0;
  let controller;
  function show(state, label, diagnostic) {
    badge.dataset.state = state;
    badge.textContent = label;
    badge.title = diagnostic;
    detail.textContent = diagnostic;
    retry.disabled = busy;
  }
  function offline() {
    generation++;
    controller?.abort();
    busy = false;
    lastResult = 0;
    show('unavailable','Sem conexão','O navegador informou que está offline.');
  }
  async function lookup(provider) {
    const ctrl = new AbortController();
    controller = ctrl;
    let timer;
    try {
      const data = await Promise.race([
        fetch(provider.url, {signal:ctrl.signal,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'})
          .then(r => { if (!r.ok) throw new Error('HTTP '+r.status); return r.json(); }),
        new Promise((_, reject) => {timer=setTimeout(() => {ctrl.abort();reject(new Error('Tempo esgotado'));},6000);}),
      ]);
      const result = provider.parse(data);
      const asn = Number(String(result.asn ?? '').replace(/^AS/i,''));
      if (!Number.isSafeInteger(asn) || asn <= 0) throw new Error('ASN indisponível');
      return {asn,org:typeof result.org==='string'?result.org.slice(0,100):''};
    } finally {clearTimeout(timer);}
  }
  async function check(force = false) {
    if (navigator.onLine === false) {offline();return;}
    if (document.hidden && !force) return;
    const now = Date.now();
    if (busy && !force) return;
    if (!force && now-lastCheck<20000) return;
    if (busy) controller?.abort();
    busy = true;
    lastCheck = now;
    const ticket = ++generation;
    if (!lastResult || now-lastResult>90000 || force) show('checking','Verificando…','Verificando o provedor da internet.');
    else retry.disabled = true;
    const errors = [];
    for (const provider of providers) {
      if (ticket !== generation) return;
      try {
        const {asn,org} = await lookup(provider);
        if (ticket !== generation) return;
        lastResult = Date.now();
        busy = false;
        const description = (org ? org+' · ' : '')+'AS'+asn+' · '+provider.name+' · '+new Date(lastResult).toLocaleTimeString('pt-BR');
        show(asn===starlinkASN?'online':'other',asn===starlinkASN?'Internet OK':'Outra rede',description);
        return;
      } catch(error) {errors.push(provider.name+': '+(error?.message || 'sem resposta'));}
    }
    if (ticket !== generation) return;
    busy = false;
    lastResult = 0;
    show('unavailable','Sem confirmação','Não foi possível identificar a rede. '+errors.join(' · '));
  }
  retry.addEventListener('click',()=>check(true));
  window.addEventListener('offline',offline);
  window.addEventListener('online',()=>check(true));
  window.addEventListener('pageshow',()=>check());
  window.addEventListener('focus',()=>check());
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) check();});
  navigator.connection?.addEventListener?.('change',()=>check(true));
  setInterval(()=>{if (!document.hidden) check();},60000);
  // Clear an old green badge immediately on resuming after a long suspension.
  setInterval(()=>{if (!document.hidden && lastResult && Date.now()-lastResult>90000) {
    lastResult=0;show('checking','Verificando…','A confirmação anterior expirou.');check(true);
  }},5000);
  check(true);
})();
