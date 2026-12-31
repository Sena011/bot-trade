// Bot SOLO segnali (nessun ordine). Le chiavi stanno nei Secrets di GitHub, mai qui.
const fs = require('fs');
const { CHIAVE, TOKEN, CHAT } = process.env;
const CAPITALE = 600, RISCHIO = 0.01;
const EURUSD = 1.10; // cambio indicativo: aggiornalo
const ASSET = {'XAU/USD':'gold price', 'BTC/USD':'bitcoin', 'QQQ':'Nasdaq 100', 'EUR/USD':'EUR USD', 'GBP/USD':'GBP USD'};
let chiamate = 0;
let motivi = [];
const NOMI = {'XAU/USD':'Oro', 'BTC/USD':'Bitcoin', 'QQQ':'Nasdaq', 'EUR/USD':'EUR/USD', 'GBP/USD':'GBP/USD'};
const scarta = (s, m) => { const riga = NOMI[s] + ': ' + m; motivi.push(riga); console.log(riga); };
let stato = {offset:0, ultimo:{}, trade:[], cal:{quando:0, eventi:[]}};
if (fs.existsSync('stato.json')) stato = JSON.parse(fs.readFileSync('stato.json','utf8'));
const salva = () => fs.writeFileSync('stato.json', JSON.stringify(stato, null, 1));
const saldo = () => stato.trade.reduce((t,x) => t + (x.risultato || 0), CAPITALE);
const scarica = async (url, opz) => (await fetch(url, opz)).text();
const telegram = async (metodo, corpo) => {
  const r = JSON.parse(await scarica('https://api.telegram.org/bot' + TOKEN + '/' + metodo,
    {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(corpo)}));
  if (!r.ok) throw new Error('Telegram: ' + r.description);
  return r.result;
};
const invia = testo => telegram('sendMessage', {chat_id:CHAT, text:testo});

async function candele(simbolo, intervallo, n, minuti) {
  if (chiamate && chiamate % 8 === 0) await new Promise(ok => setTimeout(ok, 61000));
  chiamate++;
  const r = JSON.parse(await scarica('https://api.twelvedata.com/time_series?symbol=' +
    encodeURIComponent(simbolo) + '&interval=' + intervallo + '&outputsize=' + n +
    '&timezone=UTC&apikey=' + CHIAVE));
  if (!r.values) throw new Error(r.message || 'dati non disponibili');
  return r.values.reverse().map(x => ({t: Date.parse(x.datetime.replace(' ','T') + (x.datetime.length > 10 ? 'Z' : 'T00:00:00Z')),
      h:+x.high, l:+x.low, c:+x.close}))
    .filter(x => x.t + minuti*60000 <= Date.now());
}

function ema(a, n) { const k = 2/(n+1); let e = a[0]; return a.map(x => e = x*k + e*(1-k)); }
function raggruppa(v, ms) { const g = {}; v.forEach(x => g[Math.floor(x.t/ms)] = x.c); return Object.values(g); }
function trend(c) { return c[c.length-1] > ema(c,50)[c.length-1] ? 1 : -1; }
function atr(v, i) {
  let s = 0;
  for (let j = i-13; j <= i; j++) s += Math.max(v[j].h - v[j].l, Math.abs(v[j].h - v[j-1].c), Math.abs(v[j].l - v[j-1].c));
  return s/14;
}

// "Macchina del tempo": setup simili nel passato, stop 1,5 ATR e target 3 ATR
function simula(v, f, l, lungo, verso) {
  let tp = 0, sl = 0, altro = 0, r = 0;
  for (let i = 600; i < v.length - 48; i++) {
    const incrocio = (f[i]-l[i])*verso > 0 && (f[i-1]-l[i-1])*verso <= 0;
    if (!incrocio || (v[i].c - lungo[i])*verso <= 0) continue;
    const e = v[i].c, a = atr(v,i);
    let esito = null;
    for (let j = i+1; j <= i+48; j++) {
      const contro = verso > 0 ? v[j].l : v[j].h, favore = verso > 0 ? v[j].h : v[j].l;
      if ((contro - (e - verso*1.5*a))*verso <= 0) { sl++; esito = -1; break; } // nel dubbio vale lo stop
      if ((favore - (e + verso*3*a))*verso >= 0) { tp++; esito = 2; break; }
    }
    if (esito === null) { altro++; esito = (v[i+48].c - e)*verso/(1.5*a); }
    r += esito - 0.1; // 0,1R di costi stimati
  }
  const n = tp + sl + altro;
  return {n: n, tp: n ? Math.round(100*tp/n) : 0, sl: n ? Math.round(100*sl/n) : 0, media: n ? r/n : 0};
}

async function analizza(s) {
  const m5 = await candele(s,'5min',200,5);
  if (!m5.length || Date.now() - m5[m5.length-1].t > 1800000) return scarta(s, 'mercato chiuso o dati fermi');
  const v = await candele(s,'15min',5000,15), d = await candele(s,'1day',200,1440);
  const c = v.map(x => x.c), f = ema(c,9), l = ema(c,21), lungo = ema(c,200);
  const i = c.length-1, verso = f[i] > l[i] ? 1 : -1;
  const fresco = (f[i-2]-l[i-2])*verso <= 0; // incrocio nelle ultime 2 candele
  if (!fresco) return scarta(s, 'nessun incrocio recente');
  if ((c[i]-lungo[i])*verso <= 0) return scarta(s, 'incrocio contro il trend');
  const c5 = m5.map(x => x.c);
  const conferme = [(ema(c5,9)[c5.length-1] - ema(c5,21)[c5.length-1] > 0 ? 1 : -1),
    trend(raggruppa(v,3600000)), trend(raggruppa(v,14400000)), trend(d.map(x => x.c))]
    .filter(x => x === verso).length;
  const st = simula(v, f, l, lungo, verso);
  if (conferme < 3) return scarta(s, 'solo ' + conferme + ' conferme su 4');
  if (st.n < 20) return scarta(s, 'pochi casi passati (' + st.n + ', ne servono 20)');
  if (st.media <= 0) return scarta(s, 'storico negativo (' + st.media.toFixed(2) + 'R su ' + st.n + ' casi)');
  if (Date.now() - (stato.ultimo[s + verso] || 0) < 7200000) return scarta(s, 'segnale simile già inviato da poco');
  const conto = saldo();
  const euro = conto*RISCHIO, e = c[i], dist = 1.5*atr(v,i);
  const unita = euro*EURUSD/dist;
  let taglia;
  if (s === 'QQQ') taglia = 'Esposizione max ' + Math.round(unita*e) + ' $ (stop al ' + (100*dist/e).toFixed(2) + '%)';
  else {
    const lotto = s === 'XAU/USD' ? 100 : s === 'BTC/USD' ? 1 : 100000;
    const lotti = Math.floor(unita/lotto*100)/100;
    taglia = lotti >= 0.01 ? 'Lotti max: ' + lotti : '⚠️ SALTA: anche 0,01 lotti superano il tuo rischio';
  }
  const dec = s === 'EUR/USD' || s === 'GBP/USD' ? 5 : 2;
  const stop = e - verso*dist, target = e + verso*2*dist, nome = verso > 0 ? 'LONG' : 'SHORT';
  await invia((s === 'QQQ' ? 'Nasdaq (QQQ)' : s) + ' ' + nome +
    '\nEntrata ~' + e.toFixed(dec) + '\nStop ' + stop.toFixed(dec) + '\nTarget ' + target.toFixed(dec) +
    '\nUscita: a stop o target, o dopo 12 ore\n' + taglia + '\nRischio ' + euro.toFixed(2) + ' € (conto ' + conto.toFixed(2) + ' €)' +
    (s === 'BTC/USD' || s === 'QQQ' ? '' : '\n⚠️ Si muove contro il dollaro: non sommare trade simili') +
    '\nConferme timeframe: ' + conferme + '/4' +
    '\nPassato (' + st.n + ' casi): target ' + st.tp + '%, stop ' + st.sl + '%, media ' + st.media.toFixed(2) + 'R' +
    '\n\n' + await titoli(ASSET[s]));
  if (taglia.indexOf('SALTA') < 0) stato.trade.push({data:new Date().toISOString(), asset:s, verso:nome, entrata:e, stop, target, rischio:euro, risultato:null});
  stato.ultimo[s + verso] = Date.now();
  return true;
}

async function aggiornaCalendario() {
  if (stato.cal.eventi && Date.now() - stato.cal.quando < 21600000) return;
  const eventi = JSON.parse(await scarica('https://nfs.faireconomy.media/ff_calendar_thisweek.json'));
  stato.cal = {quando:Date.now(), eventi:eventi.filter(e => e.impact === 'High' && ['USD','EUR','GBP'].includes(e.country))
    .map(e => ({t:Date.parse(e.date), v:e.country}))};
}

// USD vale per tutti; EUR e GBP solo per la loro coppia
function newsVicina(s) {
  const valute = ['USD', s.split('/')[0]];
  return stato.cal.eventi.some(e => valute.includes(e.v) && Math.abs(e.t - Date.now()) < 3600000);
}

async function titoli(q) {
  try {
    const xml = await scarica('https://news.google.com/rss/search?hl=en-US&gl=US&ceid=US:en&q=' + encodeURIComponent(q + ' when:1d'));
    return [...xml.matchAll(/<item><title>(.*?)<\/title>/g)].slice(0,2).map(m => '• ' + m[1]).join('\n');
  } catch (e) { return 'Titoli non disponibili'; }
}

async function controlla() {
  motivi = [];
  try { await aggiornaCalendario(); }
  catch (e) { console.log('Calendario non disponibile'); return 'Calendario non disponibile: nessun controllo.'; }
  let trovati = 0, errori = 0;
  for (const s of Object.keys(ASSET)) {
    try {
      if (newsVicina(s)) scarta(s, 'pausa per dato economico importante');
      else if (await analizza(s)) trovati++;
    }
    catch (e) { errori++; scarta(s, 'errore: ' + e.message); }
  }
  if (trovati) return '';
  return 'Nessun nuovo setup valido adesso.\n\n' + motivi.join('\n');
}

async function comandi() {
  let chiesto = false;
  for (const u of await telegram('getUpdates', {offset:stato.offset})) {
    stato.offset = u.update_id + 1;
    const m = u.message;
    if (!m || String(m.chat.id) !== String(CHAT) || !m.text) continue;
    const parti = m.text.trim().split(/\s+/), cmd = parti[0].toLowerCase();
    if (cmd === '/segnali') chiesto = true;
    else if (cmd === '/conto') await invia('Conto: ' + saldo().toFixed(2) + ' €');
    else if (cmd === '/risultato') {
      const valore = Number((parti[1] || '').replace(',', '.'));
      const t = [...stato.trade].reverse().find(x => x.risultato === null);
      if (!parti[1] || isNaN(valore)) await invia('Scrivi per esempio: /risultato -6');
      else if (!t) await invia('Nessun trade aperto nel registro.');
      else { t.risultato = valore; await invia('Registrato su ' + t.asset + ' ' + t.verso + '. Conto: ' + saldo().toFixed(2) + ' €'); }
    } else await invia('Comandi: /segnali, /conto, /risultato importo');
  }
  return chiesto;
}

(async () => {
  try {
    const chiesto = await comandi();
    const esito = await controlla();
    const manuale = process.env.EVENTO === 'workflow_dispatch';
    if ((chiesto || manuale) && esito) await invia(esito);
  } finally { salva(); }
})().catch(e => { console.log(e.message); process.exit(1); });
