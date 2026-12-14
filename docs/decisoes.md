# Decisões e regras do painel

As redes digitais não entregam tudo pronto: cada uma informa coisas diferentes e algumas faltam. Aqui está, em poucas linhas, cada regra que o painel usa para preencher essas lacunas e o motivo dela.

## O que entra

**BrandMeister: só o tráfego do Brasil.**
Entram os TGs que começam com 724 e quem tem DMR ID brasileiro (724…). Indicativos vigiados e TGs favoritos entram de qualquer lugar.
*Por quê:* o feed do BrandMeister é mundial. Guardar tudo encheria o disco com conversas que ninguém vai olhar.

**TGIF: a mesma regra do BrandMeister.**
Entram TGs 724… e DMR IDs 724…, mais vigiados e TGs favoritos da TGIF.
*Por quê:* o feed da TGIF também é mundial. Usar a mesma regra deixa as duas redes DMR comparáveis.

**TGIF: o fim do câmbio é deduzido pelo silêncio.**
A TGIF manda um aviso a cada ~15 s enquanto a pessoa fala, mas não avisa quando ela solta o PTT. Depois de 40 s sem aviso, o câmbio é dado por encerrado. Por isso o card "Transmitindo agora" da TGIF fica até ~40 s a mais na tela. A duração (do 1º ao último aviso) é aproximada, e um câmbio curto, com um aviso só, fica sem duração ("—").
*Por quê:* é a única pista que a TGIF dá. Esperar menos cortaria câmbios longos em pedaços, porque às vezes o aviso atrasa até ~30 s.

**Câmbios antigos reenviados são descartados.**
Um "fim de câmbio" que chega mais de 3 minutos atrasado não é gravado. Se o atraso vira rotina, aparece o aviso "BrandMeister atrasado".
*Por quê:* ao reconectar, o BrandMeister reenvia sessões antigas, e elas apareceriam como se fossem agora.

**Transmissão sem aviso de fim sai da tela depois de 15 minutos.**
*Por quê:* o BrandMeister só avisa o início e o fim da fala. Se o fim se perde, o card ficaria preso em "transmitindo".

**Refletores interligados contam uma vez só.**
Mesmo indicativo em refletores diferentes, com até 90 s de diferença, é o mesmo câmbio.
*Por quê:* REF018, REF105 e XLX070, por exemplo, são interligados. A mesma fala apareceria duas ou três vezes.

## Quem é quem

**Indicativo base.**
PU1JQD, PU1JQD/M, PU1JQD-P e "PU1JQD B" são a mesma pessoa em vigiados, rankings e ficha.
*Por quê:* o sufixo muda com o equipamento (móvel, portátil, módulo), mas o operador é o mesmo.

**Registro só com DMR ID fica fora dos rankings de pessoas.**
*Por quê:* sem indicativo não dá para saber quem é. Esses registros ainda contam no TG e nos totais.

**Pontes e repetidoras são marcadas, e não apagadas.**
Elas contam no TG, nos destinos e nos modos. Ficam fora de Top indicativos, Indicativos novos e alerta de vigiado. A chave "Incluir pontes" começa desligada.
*Por quê:* a ponte retransmite outras pessoas com o próprio indicativo. Se entrasse como operador, ganharia todos os rankings sem ter falado.

**Nome que falta é completado pelo mesmo indicativo em outra rede.**
P25 e NXDN não informam o nome. Se o indicativo já apareceu com nome no BrandMeister ou num XLX, o painel usa esse nome. Um nome informado pela própria rede nunca é trocado.
*Por quê:* o nome já estava no banco. Não precisa de fonte nova nem de guardar dados pessoais de fora.

## Nomes dos TGs

**Cada rede DMR tem os seus TGs.**
O mesmo número é outro TG em outra rede: 72444 é São Paulo no BrandMeister e ARSATC na TGIF. Rodadas e favoritos são separados por rede, e um TG da TGIF aparece como "TGIF · TG 72464". Os nomes dos TGs da TGIF vêm da própria TGIF. A tabela do DVBrazil vale só para o BrandMeister.
*Por quê:* juntar os dois misturaria conversas que não têm nada a ver uma com a outra.

**TG brasileiro sem nome recebe o nome do mapa do DVBrazil.**
Os TGs estaduais ganham também o selo do estado, por exemplo "TG 72444 · São Paulo SP". O nome enviado pelo BrandMeister tem prioridade. A tabela fica em `app/static/tg-br.js`.
*Por quê:* o BrandMeister não manda nome para quase nenhum TG brasileiro, e o número sozinho não diz a região.

**O TG estadual não define o estado do operador.**
*Por quê:* muita gente entra no TG de outro estado para conversar. Usar o TG estragaria o mapa por estado.

**Echotest (724997) e Parrot (9990) são testes de voz.**
Eles ficam fora das rodadas e dos rankings de destinos, aparecem em cinza no Last Heard e são contados à parte nos Relatórios.
*Por quê:* a pessoa fala sozinha e ouve a própria voz de volta. Não é conversa.

**Transmissão no TG 724193 (Emergência Nacional) dispara um alerta.**
Aparece uma faixa vermelha no topo com som próprio. O alerta vale mesmo com filtro de modo ou com os sons de destino silenciados, e some com o ✕ ou depois de 30 minutos.
*Por quê:* é raro, mas quando acontece alguém pode precisar de ajuda.

## Modo e rede

**O selo de modo diz como a pessoa entrou, e o selo cinza diz onde ela falou.**
Num XLX multimodo (ex.: XLX026 C), um aparece "DMR" e outro "YSF" na mesma conversa. O selo cinza ("BM", "TGIF", "XLX026") mostra a rede. BrandMeister e TGIF são sempre DMR, e mesmo assim mostram os dois selos, como todas as redes.
*Por quê:* o XLX converte entre os modos. O modo mostra o equipamento de cada um, e a rede evita confundir DMR num XLX com o BrandMeister ou a TGIF. O DMR é a "língua" do rádio. BrandMeister e TGIF são redes diferentes que levam essa língua.

**Tempo no ar só onde a rede informa duração.**
Isso vale para BrandMeister, XLX026, P25 e NXDN. Na TGIF a duração é aproximada (veja acima). Nos outros refletores aparece "—".
*Por quê:* os dashboards XLX comuns guardam só o horário em que o indicativo foi ouvido. Inventar uma duração seria pior que não mostrar.

## Rodadas

**Rodada é quando 2 ou mais indicativos falam no mesmo destino, sem pausa maior que 5 minutos.**
O card mostra quem falou nos últimos 10 minutos. Quem saiu vira "+N passaram por aqui".
*Por quê:* um câmbio solto ou um teste de rádio não é conversa. Já 5 minutos de silêncio indicam que a roda acabou.

**TGs de chamada ficam à parte.**
O TG 724 e os TGs marcados como "chamada" aparecem compactos, no fim da lista.
*Por quê:* nesses TGs as pessoas chamam e mudam de TG. A "rodada" nunca termina e esconderia as conversas de verdade.

## Estado do operador (mapa)

**Ordem das fontes: RadioID.net, depois o prefixo do indicativo, depois "sem estado".**
O prefixo usa o número e a 1ª letra do sufixo (ex.: PU5 A–L = SC, M–Z = PR) e acerta ~98,6% dos casos.
*Por quê:* o RadioID é o que a pessoa declarou. O prefixo cobre quem não tem cadastro, comum em D-STAR, YSF e P25, mas indica onde a licença foi emitida, não onde a pessoa mora hoje.

**Estrangeiros ficam fora do mapa, contados à parte.**
DMR ID brasileiro sem indicativo conta como brasileiro sem estado.

**Não há correção manual de estado nem consulta a sites de indicativos.**
*Por quê:* a correção manual daria trabalho sem fim. Os sites de indicativos exigem conta paga ou não permitem cópia automática.

## Tela

**Os Relatórios abrem por cima do Monitor, sem sair da página.**
O relatório é o mesmo `relatorios.html`, só que exibido dentro do Monitor. Aberto direto pelo endereço, ele funciona sozinho.
*Por quê:* trocar de página fecha a anterior, e o navegador encerra junto o som do 🎧 Ouvir e os alertas.

**Nos Relatórios, além do modo, dá para filtrar a rede.**
O modo diz com que rádio a pessoa falou (DMR, YSF, D-STAR…). A rede diz por onde (BrandMeister, TGIF, XLX026…). Os dois filtros se combinam. O menu fica só nos Relatórios, e o Monitor segue só com os modos.
*Por quê:* só pelo modo não dá para separar a TGIF do BrandMeister, que são os dois DMR, nem ver tudo de um XLX, onde cada um entra com um rádio. Um botão por rede encheria a tela, porque são mais de 12.

**O filtro de modo só muda a tela.**
A coleta continua, e cada navegador lembra o seu filtro.

**Vigiados ignoram o filtro de modo.**
*Por quê:* quem você vigia não pode sumir só porque você está olhando outro modo.

**A posição (#) nos rankings é a do ranking completo**, mesmo depois de uma busca.
*Por quê:* para saber em que lugar alguém está, e não em que lugar da busca.

## Coleta e rede

**Ligado 24h é o padrão. A parada automática (5 a 60 min sem painel aberto) é opcional.**
O botão Parar desliga de vez, até alguém clicar em Iniciar.
*Por quê:* rodadas, rankings e mapa dependem de histórico contínuo. Quem se preocupa com o consumo de rede pode parar.

**Abrir os Relatórios não liga a coleta.**
*Por quê:* os relatórios só leem o que já está guardado.

**🎧 Ouvir funciona só para TGs do BrandMeister, no máximo 5 ao mesmo tempo.**
*Por quê:* o áudio vem do Hoseline, que é do BrandMeister e tem esse limite. Os refletores e a TGIF não oferecem áudio aberto.
