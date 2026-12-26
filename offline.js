(() => {
  'use strict';
  const status = document.querySelector('[data-offline-status]');
  const check = document.querySelector('[data-offline-check]');
  const apply = document.querySelector('[data-offline-apply]');
  if (!status || !check || !apply) return;
  if (!('serviceWorker' in navigator)) {
    status.textContent = 'Este navegador não disponibiliza armazenamento offline.';
    check.disabled = true;
    return;
  }
  let registration, applying = false, checking = false, lastUpdate = 0;
  const confirmCache = async worker => {
    if (!worker) return null;
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const done = result => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(result);
      };
      const timer = setTimeout(() => done(null), 10000);
      channel.port1.onmessage = event => done(event.data);
      try { worker.postMessage({type:'CHECK_CACHE'}, [channel.port2]); }
      catch { done(null); }
    });
  };
  function showUpdate() {
    apply.hidden = !(registration && registration.waiting);
  }
  async function verify() {
    if (!registration || checking) return;
    checking = true;
    check.disabled = true;
    try {
      const worker = navigator.serviceWorker.controller || registration.active;
      const result = await confirmCache(worker);
      if (result && result.ready && navigator.serviceWorker.controller) {
        status.textContent = 'Cópia local ' + result.release + ' pronta para uso sem internet.';
      } else {
        status.textContent = 'Cópia local ainda não confirmada. Mantenha a página aberta com internet e verifique novamente.';
      }
      showUpdate();
    } finally {
      checking = false;
      check.disabled = false;
    }
  }
  function watchRegistration() {
    showUpdate();
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' || worker.state === 'activated') {
          showUpdate();
          void verify();
        }
      });
    });
  }
  function lookForUpdates(force = false) {
    if (!registration || navigator.onLine === false) return;
    if (!force && Date.now() - lastUpdate < 300000) return;
    lastUpdate = Date.now();
    // No automatic page reload while connected to the vehicle.
    registration.update().then(showUpdate).catch(() => {});
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (applying) location.reload();
    else void verify();
  });
  check.addEventListener('click', () => { lookForUpdates(true); void verify(); });
  apply.addEventListener('click', () => {
    if (!registration?.waiting) return;
    if (!window.confirm('Atualizar o painel agora? Isso interrompe temporariamente as conexões Bluetooth. Faça isso com o veículo estacionado.')) return;
    applying = true;
    apply.disabled = true;
    registration.waiting.postMessage({type:'APPLY_UPDATE'});
  });
  window.addEventListener('online', () => { lookForUpdates(); void verify(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) lookForUpdates();
  });
  navigator.serviceWorker.register('./sw.js', {scope:'./', updateViaCache:'none'}).then(async reg => {
    registration = reg;
    watchRegistration();
    if (reg.active) void verify();
    else {
      status.textContent = 'Salvando arquivos do painel no iPhone…';
      await navigator.serviceWorker.ready;
      void verify();
    }
    lookForUpdates();
  }).catch(() => {
    status.textContent = 'Não foi possível preparar a cópia local. Abra com internet e recarregue a página.';
  });
})();
