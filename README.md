# Radio Digital Monitor

Painel web para homelab que acompanha, em tempo real, o tráfego das redes de rádio digital:
**DMR** (BrandMeister e TGIF), **D-STAR**, **YSF**, **M17**, **P25** e **NXDN**.

Não precisa de hotspot nem de rádio. Os dados vêm dos feeds e dashboards públicos de cada rede.

- **Transmitindo agora**: quem está no ar, com o tempo de transmissão correndo.
- **Last Heard**: todas as redes numa lista só, com 12, 50, 100, 150 ou 200 chamadas.
- **Filtro por modo**: marque um ou vários modos (DMR, D-STAR, YSF…).
- **Indicativos vigiados**: alerta visual e sonoro quando alguém da sua lista aparece.
- **Rodadas agora** e **destinos favoritos**: onde tem gente conversando, com alerta quando começa uma rodada num TG ou módulo favorito.
- **🎧 Ouvir**: escute os TGs do BrandMeister no próprio painel, até 5 ao mesmo tempo.
- **Balão do indicativo**: clique num indicativo para ver o resumo dos últimos 30 dias, vigiar, abrir a ficha ou o QRZ.
- **Relatórios**: horários de pico, atividade por modo, mapa de operadores por estado, top destinos e indicativos, ficha de cada indicativo e exportação em CSV, com até 1 ano de histórico.
- **Ligado 24h ou econômico**: parada automática escolhida no painel, botão **Parar** que desconecta de verdade, backup diário do banco.

![Monitor: transmitindo agora, rodadas e o player 🎧 ouvindo um TG](docs/monitor.png)

<details>
<summary>Mais prints</summary>

Balão do indicativo no Last Heard:

![Balão do indicativo](docs/balao.png)

Relatórios: mapa de calor e atividade por modo:

![Relatórios](docs/relatorios.png)

Operadores por estado:

![Mapa de operadores por estado](docs/mapa.png)

Ficha do indicativo:

![Ficha do indicativo](docs/ficha.png)

</details>

> Nos prints, os nomes dos operadores estão borrados. Indicativos, nomes e destinos vêm dos feeds públicos do BrandMeister e dos refletores.

## Subir

Em qualquer máquina com Docker (CasaOS, Proxmox/LXC, Unraid, Synology, Linux…):

```bash
docker compose up -d --build
```

Abra `http://IP-DO-SERVIDOR:8140`. A porta pode ser trocada em `docker-compose.yml`.

Depois de mudar o `docker-compose.yml`, rode `docker compose up -d` de novo.

## De onde vêm os dados

| Modo | Fonte | Observações |
|---|---|---|
| DMR | Feed **Last Heard do BrandMeister**: socket.io em `wss://api.brandmeister.network`, path `/lh`. É o mesmo feed usado pelo Hoseline. | Tempo real, com duração. O feed é **mundial**: o filtro é aplicado no homelab. |
| DMR | **TGIF Live Watch** ([tgif.network/lastheard-v3.php](https://tgif.network/lastheard-v3.php)): socket.io v2 em `wss://tgif.network`, sem login. É o canal que a própria página usa, sem documentação pública. | Tempo real, mas a duração é aproximada. Feed **mundial**, com o mesmo filtro do BrandMeister. |
| D-STAR, YSF, DMR, M17 | Dashboards dos refletores **XLX/REF/URF** (`REFLETORES`) | O protocolo vem do dashboard ou da página de nós (`?show=repeaters`). |
| D-STAR, YSF, DMR (XLX026) | API JSON do dashboard do XLX026 | Tem duração e quem está no ar. |
| P25, NXDN | Dashboards **DG9VH** dos refletores G4KLX (`REFLETORES_P25_NXDN`) | Tem duração. O `txinfo.php` mostra quem está no ar. |

Detalhes e limitações:

- **Dashboards XLX padrão** guardam só o último horário de cada indicativo. Por isso **não há duração** (aparece "—"), e nos que mostram só hora:minuto a precisão é de 1 minuto.
- **Fuso dos dashboards**: o painel descobre sozinho se o dashboard está em horário de Brasília ou em UTC. Horários no futuro são descartados.
- **Refletores interligados** (ex.: REF018, REF105 e XLX070) mostram a mesma chamada. O painel junta as repetidas: mesmo indicativo, refletores diferentes, até 90 s de diferença.
- **BrandMeister**: só chamadas em grupo para TGs reais. O feed manda início, uma atualização logo depois e fim, então o card fica no ar até o aviso de fim (no máximo 15 min sem notícia).
- **TGIF**: manda um aviso a cada ~15 s enquanto a pessoa fala e não avisa o fim. O câmbio fecha depois de 40 s sem aviso, então a duração é aproximada e o card fica um pouco mais na tela. Os números de TG da TGIF não são os do BrandMeister: o painel mostra `TGIF · TG 72464`. Se a TGIF mudar o site, a coleta dela pode parar até ser ajustada, e o resto do painel segue normal.
- **YSF 55555** (BR-DStar Brazil) é ligado ao XLXBRA módulo C, então já chega pelo dashboard do XLXBRA.
- **P25 18 e P25 70** são módulos do REF018 e do XLX070, que já estão em `REFLETORES`.
- Os endereços P25/NXDN vêm da lista de hosts do Pi-Star: `https://www.pistar.uk/downloads/P25Hosts.json` e `NXDNHosts.json`.

## Decisões e regras

As redes não entregam tudo pronto: umas não mandam o nome, outras a duração, e algumas mostram a mesma fala duas vezes. As regras que o painel usa para preencher essas lacunas estão em **[docs/decisoes.md](docs/decisoes.md)**, cada uma com o motivo em uma linha.

Exemplos:
- o que conta como rodada;
- como sai o estado do operador;
- por que pontes não entram nos rankings;
- o que significa o selo de modo num XLX.

## Usando o painel

### Filtro por modo

- **Todos** mostra tudo. Clique em um ou mais modos para ver só eles.
- Last Heard, Transmitindo agora, os indicadores do topo, Top destinos e as barras de atividade seguem o filtro.
- Só muda a tela, a coleta continua. Cada navegador lembra o seu filtro.
- **Incluir pontes** (desligada por padrão): mostra ou esconde o tráfego das pontes/repetidoras (`PONTES_DMR_ID` e `PONTES_INDICATIVOS`) no monitor e nos relatórios. Os dados ficam guardados de qualquer jeito. A ficha de um indicativo sempre mostra tudo dele.

### Indicativos vigiados

- Adicione pelo campo do card e remova no ✕. A lista fica salva no servidor e vale para qualquer aparelho.
- A comparação é pelo **indicativo base**: vigiar `PU1JQD` também pega `PU1JQD/M`, `PU1JQD-P` e `PU1JQD B`.
- Um vigiado é capturado em **qualquer TG do BrandMeister ou da TGIF**, mesmo fora do filtro de Brasil.
- Ele aparece com ★ e em amarelo no card, em Transmitindo agora e no Last Heard. Isso vale **sempre, mesmo com o filtro de modo ligado**.
- Status no card: "no ar agora → destino", "visto há X min" ou "não visto hoje".

### Rodadas agora

Card no Monitor com os destinos (TG ou módulo de refletor) onde **2 ou mais pessoas** estão conversando, sem pausa maior que 5 min. Mostra quem participa nos **últimos 10 minutos** (verde = falando agora; quem saiu vira "+N passaram por aqui"), quantos câmbios e há quanto tempo começou. Segue o filtro de modo e a chave "Incluir pontes". A ☆ de cada rodada adiciona o destino aos favoritos.

**TGs de chamada** (começa com o TG 724): muita gente chama e sai para outro TG, então a "rodada" nunca acaba. Eles ficam compactos, com a etiqueta "chamada", no fim da lista, mostrando só quem está ativo nos últimos 10 min. Marque ou desmarque pelo link "marcar como chamada" que aparece ao passar o mouse na rodada; a lista fica salva no servidor.

### Destinos favoritos

TGs do BrandMeister (`724`, `TG 7248890`), TGs da TGIF (`TGIF 72464`) ou módulos de refletor (`XLX026 C`) que você quer acompanhar. Quando **começa uma rodada** num favorito, toca um alerta próprio (três notas de marimba, diferente do alerta de indicativo). O 🔔 silencia aquele destino até meia-noite. Favoritar um destino que já está em rodada não toca: avisa a próxima. TGs favoritos passam pelo filtro do BrandMeister (ou da TGIF) mesmo fora de `FILTRO_TG`/`FILTRO_ID_ORIGEM`. A lista fica salva no servidor.

### 🎧 Ouvir os TGs

Os TGs do BrandMeister têm um botão **🎧 Ouvir** em *Transmitindo agora*, *Rodadas agora* e *Destinos favoritos*. Com dois ou mais favoritos, aparece também **🎧 Ouvir os favoritos**. O áudio toca no próprio painel, numa barra no rodapé:
- quem está falando, com indicativo e nome;
- o nível do áudio, o volume e o **🔊 Reforço** (Desligado, Leve +10 dB, Médio +18 dB ou Forte +27 dB): um compressor que sobe quem fala baixo sem estourar quem fala alto (fica salvo no navegador);
- os TGs que você está ouvindo, com ✕ para tirar cada um;
- **Parar**, que desliga tudo.

Dá para ouvir **até 5 TGs ao mesmo tempo**.

- O áudio vem do mesmo serviço do [BrandMeister Hoseline](https://hose.brandmeister.network/): o servidor do BrandMeister já decodifica a voz e o navegador conecta direto lá. O servidor do painel não participa, não precisa de codec nem de senha.
- Gasta uns 8 KB/s só enquanto alguém fala, e só enquanto você estiver ouvindo.
- É um serviço do BrandMeister sem documentação pública: se mudarem, o botão pode parar de funcionar até ser ajustado. O resto do painel não é afetado.
- Só BrandMeister (DMR). A TGIF e os refletores XLX/REF/YSF não têm áudio público.
- Só ouvir. Para falar, use um app como DroidStar ou VoxDMR.

### Alerta sonoro

- Toca quando um vigiado aparece depois de **30 min sem ser ouvido**, para não tocar a cada câmbio da roda.
- O som é um chiado de squelch, depois a letra **K** em CW (−·−, "câmbio") e dois toques de sino.
- 🔔 / 🔕 silencia **aquele indicativo até a meia-noite**, só naquele navegador.
- O navegador só libera som depois de um clique na página. Use "🔊 testar som" para ouvir e liberar.

### Relatórios

Aba **Relatórios** (`/relatorios.html`). Ela só lê o histórico guardado: abrir esta aba **não liga a coleta** e não gasta rede.

- **Período**: hoje, 7 dias, 30 dias, 1 ano ou datas escolhidas. Usa o mesmo filtro de modos do monitor.
- **Rede**: menu ao lado dos modos (BrandMeister, TGIF, XLX026, REF018…, só as que têm câmbios no período). Combina com os modos: *XLX026* traz tudo do XLX026, em qualquer modo; *XLX026 + YSF* só quem entrou por YSF lá. Vale para todos os cards, a ficha e os CSVs, e fica só nos Relatórios.
- **Resumo**: câmbios, indicativos diferentes, destinos e tempo no ar.
- **Quando a rede fica movimentada**: mapa de calor de dia da semana × hora.
- **Atividade por modo**: barras empilhadas, por hora (hoje), por dia (até 3 meses) ou por semana (períodos maiores).
- **Top destinos** e **Top indicativos**: este último ordena por câmbios ou por tempo no ar.
- **Indicativos novos**: vistos pela primeira vez no período, comparando com todo o histórico guardado.
- **Ficha do indicativo**: horários em que aparece, onde aparece e as últimas 200 aparições. Clique em qualquer indicativo das tabelas para abrir a ficha.
- **CSV**: cada relatório tem um botão. O arquivo usa `;` e abre direto no Excel em português.

Os rankings de pessoas ignoram registros que só têm o DMR ID, sem indicativo conhecido, e as pontes/repetidoras (`PONTES_DMR_ID` e `PONTES_INDICATIVOS`). Em Top destinos, o TG mostra quantos câmbios vieram "via ponte".

### Operadores por estado (mapa)

Card nos Relatórios com o mapa do Brasil colorido pela quantidade de **operadores diferentes** no período, mais o ranking por estado (com CSV). De onde vem o estado de cada operador, nesta ordem:

1. **RadioID.net**: o estado cadastrado, ou seja, onde a pessoa diz morar. Vem da base pública (`user.csv`, ~17 MB, baixada uma vez por dia; só os ~7 mil cadastros brasileiros ficam em `data/radioid-br.csv`). Procura pelo DMR ID e, nos refletores, pelo indicativo.
2. **Prefixo do indicativo**, para quem não tem cadastro, comum em D-STAR, YSF e P25, que não exigem DMR ID. O número do prefixo dá a região, e a 1ª letra do sufixo separa os estados dentro dela (ex.: PU5 A–L = SC, M–Z = PR). A tabela fica em `app/prefixo.py` e acerta o estado do RadioID em ~98,6% dos casos. É uma **estimativa**: o prefixo diz onde a licença foi emitida, e quem mudou de estado aparece no estado antigo. Na tabela, o card mostra quantos de cada estado vieram do prefixo.

**Estrangeiros** não entram no mapa: o rodapé do card os conta à parte, junto com quantos brasileiros vieram de cada fonte e quantos ficaram sem estado. A escala é logarítmica em 5 faixas, para São Paulo não apagar o resto. Contorno dos estados: malha do IBGE (`static/brasil-uf.json`).

### Parar / automático

| Situação | Comportamento |
|---|---|
| Parada automática em **Nunca (24h)** (padrão) | Fica conectado o tempo todo, mesmo com o painel fechado |
| Abre o painel | Conecta nas redes |
| Botão **Parar** | Desconecta na hora (tráfego zero). Só volta com **Iniciar**, mesmo depois de reiniciar o container |
| Parada automática em 5, 10, 30 ou 60 min, sem nenhuma aba aberta por esse tempo | Desconecta sozinho |
| Reabre o painel | Reconecta sozinho, exceto se foi parado no botão |

A **Parada automática** é escolhida no seletor ao lado do botão Parar. A escolha fica salva no servidor, vale para qualquer navegador e sobrevive a reinícios do container.

O card **Tráfego recebido** mostra a taxa atual e o total do dia. Com tudo ligado, o BrandMeister sozinho usa cerca de 10 KB/s, o o que dá perto de 0,45 GB/dia (cerca de 13 GB/mês) ligado 24h.

### Aviso de BrandMeister atrasado

Às vezes o próprio BrandMeister passa a entregar os câmbios com minutos de atraso. Como câmbios velhos são descartados (para não repetir sessões antigas), parece que o painel parou. O monitor mede o atraso de cada início de câmbio e, quando a mediana dos últimos 2 minutos passa de `BM_ATRASO_AVISO_S` (2 min), mostra um aviso no topo e "atrasado ~N min" em **Status das redes**. Some sozinho quando o feed normaliza.

### Backup do banco

Todo dia às 3h (ou assim que o container subir, se perdeu a hora), o monitor faz uma cópia consistente do banco, compactada, em `/DATA/backup-sistema/RadioMonitor` no homelab. Ficam as 7 últimas cópias diárias (`diario-AAAA-MM-DD.db.gz`) e 4 semanais (`semanal-AAAA-MM-DD.db.gz`). O card **Status das redes** mostra quando foi o último backup.

A pasta fica no mesmo disco do banco: protege contra banco corrompido ou apagado sem querer, mas não contra falha do disco.

Para restaurar:

```bash
cd /DATA/AppData/RadioMonitor
docker compose stop
sudo sh -c 'zcat /DATA/backup-sistema/RadioMonitor/diario-AAAA-MM-DD.db.gz > data/radio-monitor.db'
sudo rm -f data/radio-monitor.db-wal data/radio-monitor.db-shm
docker compose start
```

## Configuração (`docker-compose.yml`)

| Variável | Padrão | O que faz |
|---|---|---|
| `FILTRO_TG` | `724*` | TGs de destino do BrandMeister e da TGIF que entram (curingas, separados por vírgula) |
| `FILTRO_ID_ORIGEM` | `724` | Prefixos do DMR ID de quem fala (724 = Brasil). Uma chamada entra se bater em qualquer um dos dois filtros |
| `REFLETORES` | — | URLs dos dashboards XLX/REF/URF, separadas por vírgula |
| `REFLETORES_P25_NXDN` | — | Dashboards DG9VH no formato `Nome=url`, separados por vírgula |
| `REFLETORES_INTERVALO_S` | `30` | De quantos em quantos segundos ler cada dashboard. Aumente para gastar menos rede |
| `PONTES_DMR_ID` | `7246613` | DMR IDs de ponte/repetidora, que retransmitem outras pessoas com o próprio ID. Contam no TG, mas não como pessoa: ficam fora de Top indicativos, Indicativos novos e dos alertas, e aparecem com a etiqueta "ponte/repetidora" |
| `PONTES_INDICATIVOS` | `PY2KCT` | Indicativos de ponte/repetidora, em qualquer rede (BrandMeister ou refletores). Útil quando a repetidora chega por um refletor, que não manda DMR ID. Mesmo efeito de `PONTES_DMR_ID` |
| `INDICATIVOS_VIGIADOS` | vazio | Lista inicial de vigiados, usada só na primeira vez. Depois a lista é editada no painel |
| `AUTO_PARAR_MINUTOS` | `0` | Valor inicial da parada automática (`0` = nunca). Usado só enquanto ninguém mudou no painel |
| `RETENCAO_DIAS` | `365` | Dias de histórico guardado (é o limite dos relatórios). Um ano fica perto de 100–150 MB |
| `BM_ATRASO_AVISO_S` | `120` | A partir de quantos segundos de atraso do feed do BrandMeister o painel mostra o aviso |
| `BACKUP_HORA` | `3` | Hora do backup diário do banco |
| `BACKUP_DIR` | `/backup` | Pasta do backup dentro do container (no compose, ligada a `/DATA/backup-sistema/RadioMonitor`) |
| `TZ` | `America/Sao_Paulo` | Fuso do container |

## API

- `GET /api/status`: estado em JSON (modo, redes, tráfego, quantos estão vendo). **Não conta** como alguém olhando, então serve para Uptime Kuma ou healthcheck.
- `GET /api/relatorio/{nome}?de=&ate=&modos=&formato=csv`: relatórios (`resumo`, `calor`, `modos`, `destinos`, `indicativos`, `novos`, `ficha`). `de` e `ate` em epoch; `ficha` pede `indicativo=`; `indicativos` aceita `ordem=tempo`.
- `WS /ws`: canal do painel. Envia `status`, `live`, `stats`, `history` e `heard`, e recebe os comandos `history`, `filter`, `stop`, `start`, `watch_add` e `watch_remove`.

## Estrutura

```
app/
  main.py         servidor (FastAPI), modos parado/automático, WebSocket do painel
  brandmeister.py coletor do feed Last Heard do BrandMeister + filtro
  tgif.py         coletor do TGIF Live Watch (mesmo filtro do BrandMeister)
  reflectors.py   coletores dos dashboards XLX/REF/URF, XLX026 (API) e DG9VH (P25/NXDN)
  store.py        SQLite: chamadas encerradas e configurações
  reports.py      consultas dos relatórios (só leitura)
  backup.py       backup diário do banco (gzip, 7 diários + 4 semanais)
  radioid.py      estado (UF) de cada operador pela base do RadioID.net
  prefixo.py      estado estimado pelo prefixo do indicativo (quem não tem RadioID)
  tgbr.py         lê a tabela de TGs brasileiros (static/tg-br.js) no servidor
  static/         painel e relatórios (HTML/CSS/JS puro, sem dependências)
    listen.js     player 🎧 dos TGs do BrandMeister (áudio do Hoseline)
    abas.js       abas Monitor | Relatórios sem sair da página (o player continua tocando)
    tg-br.js      TGs brasileiros: nome, estado, testes de voz e emergência (mapa do DVBrazil)
docs/             prints do README e decisoes.md (as regras do painel e o porquê)
data/             banco SQLite (volume do Docker, fora do git)
```

## Desenvolvimento

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --port 8080
```

O banco fica em `./data/radio-monitor.db`. Para apontar para outro lugar, use `DATA_DIR`.

## Licença

Copyright (c) 2026 Felipe FM (PU1JQD). Distribuído sob a **[PolyForm Strict License 1.0.0](LICENSE.md)**.

Resumo (informativo; vale o texto oficial em inglês do `LICENSE.md`):

- **Pode** usar para fins **não comerciais** (uso pessoal, estudo, radioamadorismo, entidades sem fins lucrativos), mantendo o aviso de copyright acima.
- **Não pode**, sem autorização por escrito do autor: modificar o código, criar trabalhos derivados, redistribuir cópias ou fazer qualquer uso comercial.

Para pedir autorização (modificar, redistribuir ou uso comercial), abra uma *issue* neste repositório.
