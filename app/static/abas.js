// Abas Monitor | Relatórios sem sair da página: os Relatórios abrem num iframe por cima do
// Monitor, ocupando a janela toda. Assim o 🎧 player, os alertas e a coleta continuam
// rodando. O relatorios.html é o mesmo de sempre e também funciona aberto sozinho.
(() => {
  const tab = document.getElementById('tab-reports');
  const TITLE = document.title;
  let frame = null;

  const tellFrame = (msg) => frame && frame.contentWindow && frame.contentWindow.postMessage({ rdm: 1, ...msg }, location.origin);
  const syncPlayer = () => tellFrame({ player: document.body.classList.contains('has-player') });

  function show(reports, ficha) {
    if (reports && !frame) {
      frame = document.createElement('iframe');
      frame.id = 'rep-frame';
      frame.title = 'Relatórios';
      frame.src = 'relatorios.html?embed=1' + (ficha ? '&ficha=' + encodeURIComponent(ficha) : '');
      frame.onload = syncPlayer;
      document.body.append(frame);
    } else if (reports) {
      tellFrame(ficha ? { refresh: true, ficha } : { refresh: true });   // dados frescos ao voltar para os Relatórios
    }
    document.body.classList.toggle('on-reports', reports);
    if (frame) frame.hidden = !reports;
    document.title = reports ? 'Relatórios · ' + TITLE : TITLE;
    if (reports) frame.focus();
  }

  // o endereço ganha "#relatorios": recarregar a página e o botão Voltar do navegador funcionam
  const fromHash = () => show(location.hash === '#relatorios');
  const go = (reports, ficha) => {
    if ((location.hash === '#relatorios') !== reports) history.pushState(null, '', reports ? '#relatorios' : location.pathname + location.search);
    show(location.hash === '#relatorios', ficha);
  };
  // "Ver ficha completa" do balão de um indicativo: abre a ficha sem sair da página
  window.Abas = { ficha: (call) => go(true, call) };
  tab.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;   // abrir em outra aba continua funcionando
    e.preventDefault(); go(true);
  });
  window.addEventListener('popstate', fromHash);
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || !e.data.rdm) return;
    if (e.data.go === 'monitor') go(false);
  });
  // o player aparece e some: o relatório deixa a folga embaixo só quando ele está na tela
  new MutationObserver(syncPlayer).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  fromHash();
})();
