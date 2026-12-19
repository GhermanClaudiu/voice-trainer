/*
 * voice-trainer – motor de analiză acustică
 * Funcționează în browser (window.VoiceAnalysis) și în Node (module.exports).
 *
 * Intrare: Float32Array cu eșantioane mono + sampleRate.
 * Ieșire: metrici prozodice (ton, volum, ritm, pauze, finaluri de frază,
 * strălucire spectrală, „aer” în voce) folosite pentru feedback.
 */
(function (root) {
  'use strict';

  const TARGET_SR = 16000;
  const WIN = 640;   // 40 ms @ 16 kHz
  const HOP = 160;   // 10 ms
  const FFT_N = 1024;
  const F0_MIN = 65, F0_MAX = 400;
  const PAUSE_MIN_FRAMES = 25; // 250 ms

  // ---------- utilitare ----------
  function downsample(x, sr) {
    const f = Math.max(1, Math.round(sr / TARGET_SR));
    if (f === 1) return { y: x, sr };
    const n = Math.floor(x.length / f);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = 0; k < f; k++) s += x[i * f + k];
      y[i] = s / f;
    }
    return { y, sr: sr / f };
  }

  function percentile(arr, p) {
    if (!arr.length) return NaN;
    const a = Array.from(arr).sort((u, v) => u - v);
    const idx = Math.min(a.length - 1, Math.max(0, (a.length - 1) * p));
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return a[lo] + (a[hi] - a[lo]) * (idx - lo);
  }
  const median = (a) => percentile(a, 0.5);
  const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
  const st = (f, ref) => 12 * Math.log2(f / ref);

  // FFT radix-2 in-place
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci;
          const ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
          const ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }

  // Autocorelație normalizată pe un cadru -> {f0, clarity}
  function pitchFrame(fr, sr) {
    const n = fr.length;
    const minLag = Math.floor(sr / F0_MAX), maxLag = Math.ceil(sr / F0_MIN);
    let mu = 0;
    for (let i = 0; i < n; i++) mu += fr[i];
    mu /= n;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = fr[i] - mu;
    const r = new Float32Array(maxLag + 2);
    for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
      let s = 0, e1 = 0, e2 = 0;
      for (let i = 0; i + lag < n; i++) {
        s += x[i] * x[i + lag]; e1 += x[i] * x[i]; e2 += x[i + lag] * x[i + lag];
      }
      r[lag] = e1 > 0 && e2 > 0 ? s / Math.sqrt(e1 * e2) : 0;
    }
    let best = -1, bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (r[lag] > r[lag - 1] && r[lag] >= r[lag + 1] && r[lag] > best) { best = r[lag]; bestLag = lag; }
    }
    if (!bestLag) return { f0: 0, clarity: 0 };
    // preferă perioada cea mai scurtă cu corelație aproape maximă (anti-octavă)
    for (let lag = minLag; lag < bestLag; lag++) {
      if (r[lag] > r[lag - 1] && r[lag] >= r[lag + 1] && r[lag] > 0.9 * best) { bestLag = lag; best = r[lag]; break; }
    }
    const a = r[bestLag - 1], b = r[bestLag], c = r[bestLag + 1];
    const den = a - 2 * b + c;
    const shift = den !== 0 ? 0.5 * (a - c) / den : 0;
    return { f0: sr / (bestLag + shift), clarity: b };
  }

  // ---------- analiza principală ----------
  function analyze(samples, sampleRate) {
    const { y, sr } = downsample(samples, sampleRate);
    const nFrames = Math.max(0, Math.floor((y.length - WIN) / HOP) + 1);
    const db = new Float32Array(nFrames);
    const hann = new Float32Array(WIN);
    for (let i = 0; i < WIN; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (WIN - 1));

    for (let f = 0; f < nFrames; f++) {
      let s = 0;
      const o = f * HOP;
      for (let i = 0; i < WIN; i++) s += y[o + i] * y[o + i];
      db[f] = 10 * Math.log10(s / WIN + 1e-12);
    }
    if (nFrames < 30) return { ok: false, reason: 'Înregistrarea e prea scurtă.' };

    const floor = percentile(db, 0.10);
    const peak = percentile(db, 0.99);
    const thr = Math.max(floor + 10, peak - 35);
    if (peak - floor < 12) return { ok: false, reason: 'Semnal prea slab sau prea mult zgomot. Vorbește mai aproape de microfon.' };

    const speech = new Uint8Array(nFrames);
    for (let f = 0; f < nFrames; f++) speech[f] = db[f] > thr ? 1 : 0;
    // umple goluri foarte scurte (< 80 ms) și elimină pocnituri (< 50 ms)
    smoothMask(speech, 8, 5);

    let first = speech.indexOf(1), last = speech.lastIndexOf(1);
    if (first < 0) return { ok: false, reason: 'Nu am detectat vorbire.' };

    const f0 = new Float32Array(nFrames);
    const clar = new Float32Array(nFrames);
    const bright = [];
    const re = new Float64Array(FFT_N), im = new Float64Array(FFT_N);
    const binHz = sr / FFT_N;
    for (let f = first; f <= last; f++) {
      if (!speech[f]) continue;
      const fr = y.subarray(f * HOP, f * HOP + WIN);
      const p = pitchFrame(fr, sr);
      if (p.clarity > 0.6 && p.f0 >= F0_MIN && p.f0 <= F0_MAX) { f0[f] = p.f0; clar[f] = p.clarity; }
      if (f0[f]) {
        re.fill(0); im.fill(0);
        for (let i = 0; i < WIN; i++) re[i] = fr[i] * hann[i];
        fft(re, im);
        let lo = 0, hi = 0;
        for (let k = 1; k < FFT_N / 2; k++) {
          const hz = k * binHz, pw = re[k] * re[k] + im[k] * im[k];
          if (hz >= 80 && hz < 5000) lo += pw;
          if (hz >= 2000 && hz < 5000) hi += pw;
        }
        if (lo > 0) bright.push(10 * Math.log10(hi / lo + 1e-12));
      }
    }
    // curăță salturi de octavă izolate
    cleanPitch(f0);

    const voicedHz = [], voicedClar = [], speechDb = [];
    for (let f = first; f <= last; f++) {
      if (speech[f]) speechDb.push(db[f]);
      if (f0[f]) { voicedHz.push(f0[f]); voicedClar.push(clar[f]); }
    }
    if (voicedHz.length < 20) return { ok: false, reason: 'Prea puține segmente vocale detectate. Încearcă din nou, mai aproape de microfon.' };

    const pitchMed = median(voicedHz);
    const stArr = voicedHz.map((h) => st(h, pitchMed));
    const pitchRange = percentile(stArr, 0.9) - percentile(stArr, 0.1);

    // fraze (separate de pauze ≥ 250 ms)
    const phrases = [];
    let pauses = 0, pauseFrames = 0;
    let runStart = first, gap = 0;
    for (let f = first; f <= last + 1; f++) {
      const sp = f <= last ? speech[f] : 0;
      if (sp) {
        if (gap >= PAUSE_MIN_FRAMES) {
          phrases.push([runStart, f - gap - 1]);
          pauses++; pauseFrames += gap;
          runStart = f;
        }
        gap = 0;
      } else {
        gap++;
      }
    }
    phrases.push([runStart, last]);

    // ritm: nuclee silabice = vârfuri locale de energie în zonele vocale
    const env = new Float32Array(nFrames);
    for (let f = 1; f < nFrames - 1; f++) env[f] = (db[f - 1] + db[f] + db[f + 1]) / 3;
    const peaks = [];
    let lastPeak = -100;
    for (let f = first + 2; f <= last - 2; f++) {
      if (!speech[f] || !f0[f]) continue;
      let isMax = true;
      for (let k = -5; k <= 5; k++) if (k && env[f + k] > env[f]) { isMax = false; break; }
      if (!isMax) continue;
      let mn = env[f];
      for (let k = -12; k <= 12; k++) { const g = f + k; if (g >= 0 && g < nFrames) mn = Math.min(mn, env[g]); }
      if (env[f] - mn < 2.5) continue;
      if (f - lastPeak < 9) continue;
      peaks.push(f); lastPeak = f;
    }
    const syll = peaks.length;

    // atac: cât de brusc urcă energia înaintea fiecărei silabe (dB / 10 ms)
    const attacks = [];
    for (const pk of peaks) {
      let mx = 0;
      for (let f = Math.max(first + 1, pk - 10); f <= pk; f++) mx = Math.max(mx, db[f] - db[f - 1]);
      attacks.push(mx);
    }

    // finaluri de frază: tonul în ultimul sfert + energia ultimei silabe
    let rising = 0, droppingEnergy = 0;
    const finals = [];
    for (const [a, b] of phrases) {
      const vf = [];
      for (let f = a; f <= b; f++) if (f0[f]) vf.push(f);
      const pk = peaks.filter((f) => f >= a && f <= b);
      if (vf.length < 15 || pk.length < 3) continue;
      const cut = vf[Math.floor(vf.length * 0.75)];
      const body = vf.filter((f) => f < cut).map((f) => f0[f]);
      const tail = vf.filter((f) => f >= cut).map((f) => f0[f]);
      let dSt = st(median(tail), median(body));
      if (Math.abs(dSt) > 8) dSt = 0; // probabil eroare de octavă
      const dDb = env[pk[pk.length - 1]] - median(pk.slice(0, -1).map((f) => env[f]));
      finals.push({ dSt, dDb });
      if (dSt > 1.5) rising++;
      if (dDb < -6) droppingEnergy++;
    }
    let speechFrames = 0;
    for (let f = first; f <= last; f++) speechFrames += speech[f];
    const speechSec = speechFrames * HOP / sr;
    const spanSec = (last - first + 1) * HOP / sr;

    const hnr = voicedClar.map((r) => 10 * Math.log10(Math.min(r, 0.999) / (1 - Math.min(r, 0.999))));

    // contur pentru grafic (ton în semitonuri față de mediană + volum)
    const contour = [];
    for (let f = first; f <= last; f += 2) {
      let sv = null;
      if (f0[f]) {
        const nb = [];
        for (let k = -3; k <= 3; k++) if (f + k >= 0 && f + k < nFrames && f0[f + k]) nb.push(f0[f + k]);
        sv = st(median(nb), pitchMed);
      }
      contour.push({ t: (f - first) * HOP / sr, st: sv, db: speech[f] ? env[f] - floor : null });
    }

    return {
      ok: true,
      duration: spanSec,
      speechSec,
      pitchMedianHz: pitchMed,
      pitchRangeSt: pitchRange,
      loudnessDb: median(speechDb),
      dynamicsDb: percentile(speechDb, 0.9) - percentile(speechDb, 0.1),
      noiseFloorDb: floor,
      syllables: syll,
      rate: syll / Math.max(speechSec, 0.1),
      pauses,
      pauseRatio: pauseFrames / Math.max(1, last - first + 1),
      phrases: finals.length,
      risingFinals: rising,
      droppingFinals: droppingEnergy,
      finals,
      brightnessDb: bright.length ? median(bright) : NaN,
      attackDb: attacks.length ? median(attacks) : NaN,
      emphasisDb: peaks.length >= 5 ? percentile(peaks.map((f) => env[f]), 0.9) - percentile(peaks.map((f) => env[f]), 0.1) : NaN,
      hnrDb: median(hnr),
      contour,
    };
  }

  function smoothMask(m, fillGap, minRun) {
    const n = m.length;
    // umple goluri scurte
    let i = 0;
    while (i < n) {
      if (m[i] === 0) {
        let j = i;
        while (j < n && m[j] === 0) j++;
        if (i > 0 && j < n && j - i < fillGap) for (let k = i; k < j; k++) m[k] = 1;
        i = j;
      } else i++;
    }
    // elimină segmente scurte
    i = 0;
    while (i < n) {
      if (m[i] === 1) {
        let j = i;
        while (j < n && m[j] === 1) j++;
        if (j - i < minRun) for (let k = i; k < j; k++) m[k] = 0;
        i = j;
      } else i++;
    }
  }

  function cleanPitch(f0) {
    const n = f0.length;
    for (let f = 2; f < n - 2; f++) {
      if (!f0[f]) continue;
      const nb = [f0[f - 2], f0[f - 1], f0[f + 1], f0[f + 2]].filter((v) => v > 0);
      if (nb.length < 2) continue;
      const m = median(nb);
      const d = Math.abs(st(f0[f], m));
      if (d > 9) f0[f] = 0; // salt izolat (aproape o octavă) -> eroare de detecție
    }
  }

  // ---------- profilurile celor 5 voci (relativ la calibrare) ----------
  // fiecare criteriu: valoare -> scor 0..1 pe o rampă între "ok" și "bine"
  function ramp(v, bad, good) {
    if (!isFinite(v)) return 0;
    if (good > bad) return Math.max(0, Math.min(1, (v - bad) / (good - bad)));
    return Math.max(0, Math.min(1, (bad - v) / (bad - good)));
  }
  function band(v, lo, hi, tol) {
    if (!isFinite(v)) return 0;
    if (v >= lo && v <= hi) return 1;
    const d = v < lo ? lo - v : v - hi;
    return Math.max(0, 1 - d / tol);
  }

  const fmt = (v, d = 1) => (v > 0 ? '+' : '') + v.toFixed(d);

  const VOICES = {
    earth: {
      wpm: [100, 120],
      name: 'Earth', ro: 'Pământ', color: '#8B5A2B',
      gist: 'Ton jos, ritm lent, pauze clare. Autoritate și calm.',
      criteria: (d) => [
        { label: 'Ton mai jos decât normalul tău', value: fmt(d.pitch) + ' st', score: ramp(d.pitch, 0, -2),
          tip: 'Tonul e prea sus. Fă câteva căscături sonore și „uh”-uri tot mai joase, apoi recitește.' },
        { label: 'Ritm mai lent', value: Math.round(d.rateRatio * 100) + '% din normal', score: ramp(d.rateRatio, 1.0, 0.8),
          tip: 'Prea repede. Respiră înainte de fiecare frază și lasă cuvintele să „cadă” în burtă.' },
        { label: 'Pauze ferme între idei', value: Math.round(d.pauseRatio * 100) + '% pauză', score: ramp(d.pauseRatio - d.basePause, 0, 0.08),
          tip: 'Lipsesc pauzele. Oprește-te complet după fiecare idee, o secundă întreagă.' },
        { label: 'Volum stabil (nu strigat)', value: fmt(d.loud) + ' dB', score: band(d.loud, -4, 4, 4),
          tip: 'Earth nu e strigat. Volum normal, greutatea vine din ton și ritm.' },
        { label: 'Finaluri care nu urcă', value: d.rising + ' din ' + d.phrases, score: d.phrases ? 1 - d.rising / d.phrases : 1,
          tip: 'Unele fraze se termină în sus, ca o întrebare. Coboară tonul pe ultimul cuvânt.' },
      ],
    },
    fire: {
      wpm: [145, 165],
      name: 'Fire', ro: 'Foc', color: '#D9480F',
      gist: 'Energie, volum, variație mare de ton. Convingere.',
      criteria: (d) => [
        { label: 'Volum crescut', value: fmt(d.loud) + ' dB', score: ramp(d.loud, 0, 6),
          tip: 'Prea puțină energie. Imaginează-ți că vorbești ultimului rând dintr-o sală mare.' },
        { label: 'Variație mare de ton', value: Math.round(d.rangeRatio * 100) + '% din normal', score: ramp(d.rangeRatio, 1.0, 1.4),
          tip: 'Tonul e prea plat. Exagerează ca un predicator pasional, apoi coboară la un nivel natural.' },
        { label: 'Ton ridicat de energie', value: fmt(d.pitch) + ' st', score: ramp(d.pitch, 0, 2),
          tip: 'Ridică puțin tonul odată cu energia, ca la o veste bună.' },
        { label: 'Tempo susținut', value: Math.round(d.rateRatio * 100) + '% din normal', score: ramp(d.rateRatio, 0.8, 1.0),
          tip: 'Ritmul a scăzut. Fire are elan: nu târî cuvintele.' },
        { label: 'Finaluri cu energie', value: d.dropping + ' din ' + d.phrases + ' cad', score: d.phrases ? 1 - d.dropping / d.phrases : 1,
          tip: 'Energia moare la sfârșitul frazelor. Ultimul cuvânt trebuie să fie cel mai puternic.' },
      ],
    },
    water: {
      wpm: [115, 135],
      name: 'Water', ro: 'Apă', color: '#1971C2',
      gist: 'Cald, moale, volum moderat. Empatie.',
      criteria: (d) => [
        { label: 'Volum mai moale', value: fmt(d.loud) + ' dB', score: band(d.loud, -7, -1, 4),
          tip: 'Prea tare pentru Water. Vorbește ca unui om aflat la un metru de tine.' },
        { label: 'Timbru cald (mai puțin strident)', value: fmt(d.bright) + ' dB', score: ramp(d.bright, 1, -2),
          tip: 'Sunetul e prea „metalic”. Relaxează gâtul și pune mâna pe piept: vibrația trebuie să fie acolo.' },
        { label: 'Ton natural, ușor ridicat', value: fmt(d.pitch) + ' st', score: band(d.pitch, -0.5, 3, 2),
          tip: 'Water stă puțin peste tonul tău normal. Gândește-te la un salut cald.' },
        { label: 'Ritm calm', value: Math.round(d.rateRatio * 100) + '% din normal', score: ramp(d.rateRatio, 1.1, 0.9),
          tip: 'Prea grăbit. Empatia are nevoie de timp.' },
        { label: 'Voce plină (nu șoptită)', value: fmt(d.hnr) + ' dB', score: ramp(d.hnr, -6, -2),
          tip: 'Prea mult aer în voce: ai alunecat spre Air. Păstrează sunetul plin, doar mai moale.' },
        { label: 'Atacuri moi (fără începuturi bruște)', value: isFinite(d.attack) ? fmt(d.attack) + ' dB/10ms' : 'refă calibrarea',
          score: isFinite(d.attack) ? ramp(d.attack, 0.5, -1.0) : null,
          tip: 'Cuvintele pornesc prea apăsat. Leagă-le între ele, ca într-un cântec de leagăn: sunetul începe din aer, nu din lovitură.' },
      ],
    },
    metal: {
      wpm: [125, 145],
      name: 'Metal', ro: 'Metal', color: '#495057',
      gist: 'Clar, strălucitor, precis. Fiecare cuvânt se aude.',
      criteria: (d) => [
        { label: 'Strălucire (frecvențe înalte)', value: fmt(d.bright) + ' dB', score: ramp(d.bright, 0, 4),
          tip: 'Sunetul e prea „înfundat”. Fă „iii” cu nasul ciupit și păstrează senzația în spatele nasului.' },
        { label: 'Volum cel puțin normal', value: fmt(d.loud) + ' dB', score: ramp(d.loud, -3, 1),
          tip: 'Prea încet. Metal taie zgomotul fără efort, dar trebuie să existe.' },
        { label: 'Finaluri ferme', value: d.dropping + ' din ' + d.phrases + ' cad', score: d.phrases ? 1 - d.dropping / d.phrases : 1,
          tip: 'Finalurile se pierd. Articulează clar ultima silabă din fiecare frază.' },
        { label: 'Tempo controlat', value: Math.round(d.rateRatio * 100) + '% din normal', score: band(d.rateRatio, 0.85, 1.15, 0.25),
          tip: 'Claritatea cere tempo constant: nici grăbit, nici târât.' },
        { label: 'Pauze între puncte', value: Math.round(d.pauseRatio * 100) + '% pauză', score: ramp(d.pauseRatio - d.basePause, -0.03, 0.05),
          tip: 'Separă punctele cu pauze scurte și clare: „Unu. [pauză] Doi.”' },
      ],
    },
    air: {
      wpm: [110, 130],
      name: 'Air', ro: 'Aer', color: '#0CA678',
      gist: 'Ușor, cu aer în sunet, ton mai sus. Viziune.',
      criteria: (d) => [
        { label: 'Aer în voce (respirație audibilă)', value: fmt(d.hnr) + ' dB', score: ramp(d.hnr, 0, -4),
          tip: 'Prea puțin aer. Începe cu o șoaptă de scenă („Hei!”), apoi adaugă puțin ton fără să pierzi aerul.' },
        { label: 'Volum redus', value: fmt(d.loud) + ' dB', score: ramp(d.loud, 0, -4),
          tip: 'Prea tare pentru Air. Coboară volumul, ca și cum ai împărtăși un secret entuziasmant.' },
        { label: 'Ton mai sus', value: fmt(d.pitch) + ' st', score: ramp(d.pitch, 0, 2),
          tip: 'Ridică tonul. Gândește-te la o poveste spusă unor copii mici.' },
        { label: 'Melodie vie', value: Math.round(d.rangeRatio * 100) + '% din normal', score: ramp(d.rangeRatio, 0.9, 1.2),
          tip: 'Tonul e plat. Air plutește: lasă vocea să urce și să coboare.' },
        { label: 'Pauze care creează așteptare', value: Math.round(d.pauseRatio * 100) + '% pauză', score: ramp(d.pauseRatio - d.basePause, -0.02, 0.06),
          tip: 'Pune o pauză înainte de ideea principală, ca să-i faci să se aplece spre tine.' },
      ],
    },
  };

  function delta(m, base) {
    return {
      pitch: st(m.pitchMedianHz, base.pitchMedianHz),
      loud: m.loudnessDb - base.loudnessDb,
      rateRatio: m.rate / base.rate,
      rangeRatio: m.pitchRangeSt / Math.max(base.pitchRangeSt, 0.5),
      bright: m.brightnessDb - base.brightnessDb,
      hnr: m.hnrDb - base.hnrDb,
      attack: m.attackDb - base.attackDb,
      pauseRatio: m.pauseRatio,
      basePause: base.pauseRatio,
      rising: m.risingFinals,
      dropping: m.droppingFinals,
      phrases: m.phrases,
    };
  }

  function evaluate(voiceKey, m, base) {
    const v = VOICES[voiceKey];
    const d = delta(m, base);
    const crit = v.criteria(d);
    const scored = crit.filter((c) => c.score != null);
    const score = Math.round(10 * mean(scored.map((c) => c.score)) * 10) / 10;
    // obiceiuri generale (indiferent de voce)
    const habits = [];
    if (m.phrases >= 2 && m.risingFinals / m.phrases > 0.4 && voiceKey !== 'air')
      habits.push('Multe fraze se termină cu tonul în sus. Afirmațiile sună ca întrebări.');
    if (m.phrases >= 2 && m.droppingFinals / m.phrases > 0.4)
      habits.push('Energia scade mult la finalul frazelor. Ultimele cuvinte se pierd.');
    if (d.rateRatio > 1.2 && voiceKey !== 'fire')
      habits.push('Ai vorbit vizibil mai repede decât de obicei. Coboară la „timpul corpului”.');
    if (m.pitchRangeSt < 2.5 && voiceKey !== 'earth')
      habits.push('Ton destul de monoton. Lasă vocea să se miște mai mult.');
    return { score, criteria: crit, delta: d, habits };
  }

  // WPM exact pentru citire ghidată: cuvintele textului / durata vorbită
  function wordCount(text) { return (String(text).match(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu) || []).length; }
  function wpm(text, m) { const n = wordCount(text); return n && m && m.ok ? n / (m.duration / 60) : NaN; }

  const api = { analyze, evaluate, delta, VOICES, wordCount, wpm };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VoiceAnalysis = api;
})(typeof window !== 'undefined' ? window : globalThis);
