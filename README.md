# voice-trainer

Antrenament personal pentru vocea în conversație: ton, ritm, intonație. Construit pe cele 5 voci din *Full Voice* (Barbara McAfee): Earth, Fire, Water, Metal, Air.

## Ce face

1. **Calibrare.** Citești un text neutru cu vocea ta normală. Aplicația îți salvează reperul: ton median, volum, ritm, pauze, strălucire, „aer” în voce.
2. **Ascultă modelul.** Fiecare voce are o replică generată cu vocea ta clonată (ElevenLabs), în `audio/`.
3. **Citește și înregistrează.** Analiza se face local, în browser. Nimic nu se trimite pe un server.
4. **Feedback.** Scor 0–10 pe vocea țintă, 5 criterii măsurate față de calibrarea ta, sfaturi de exercițiu, obiceiuri de urmărit (finaluri care urcă sau se pierd, grabă, monotonie) și conturul tonului suprapus peste model.
5. **Ritm în cuvinte/minut.** La citire ghidată WPM-ul e exact (numărul de cuvinte e cunoscut). Intervalele pe voce sunt repere orientative afișate, nu intră în scor; scorul folosește ritmul relativ la calibrare.
6. **Comutare.** Același text citit în două voci, cu numărul de dimensiuni pe care contrastul e clar și conturul tonului suprapus.
7. **Textul meu.** Lipești textul unei prezentări reale, alegi vocea și exersezi.
8. **Istoric.** Scorurile se salvează pe dispozitiv (localStorage), cu export JSON.

## Structură

- `index.html` – interfața (fără dependențe, fără build).
- `analysis.js` – motorul de analiză: ton (autocorelație), volum, nuclee silabice (ritm), pauze, finaluri de frază, strălucire spectrală 2–5 kHz, HNR. Profilurile celor 5 voci și regulile de scor sunt în `VOICES`.
- `audio/` – replicile model, câte una pe voce.

## Rulare

Microfonul cere https sau localhost.

- Local: `python3 -m http.server 8000`, apoi deschizi `http://localhost:8000`.
- Pe telefon: activează GitHub Pages (Settings → Pages → Deploy from branch → `main` / root) și deschide adresa `https://<utilizator>.github.io/voice-trainer/`. Pe Pages gratuit, repository-ul trebuie să fie public.

## Limite

- Măsurătorile sunt aproximări acustice. Water și Air sunt cel mai greu de separat.
- Pentru comparații corecte folosește același telefon, aceeași cameră și aceeași distanță față de microfon ca la calibrare.
- Pragurile din `VOICES` sunt un punct de plecare. Ajustează-le după primele săptămâni de date.
