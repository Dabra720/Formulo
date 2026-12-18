# Formulo

Een PWA om formulieren te maken, in te vullen en als PDF te delen.
Alles blijft op het toestel: geen backend, geen database, werkt offline.

## Wat kan het

- **Formulieren bouwen** met velden: tekst, lange tekst, getal, datum, keuzelijst, vinkje, handtekening, foto en kopjes. Velden zijn te verplaatsen, dupliceren en verplicht te maken.
- **Invullen** met controle op verplichte velden. Een handtekening zet je met je vinger, een foto maak of kies je met de camera.
- **PDF maken en delen** via het deelmenu van het toestel (mail, WhatsApp enz.). Waar delen niet kan, wordt de PDF gedownload.
- **Ingevulde formulieren bewaren**, later wijzigen, opnieuw delen of als basis voor een nieuwe gebruiken.
- **Formulieren exporteren/importeren** als JSON, als back-up of om naar een ander toestel over te zetten.

## Techniek

- Gewone HTML, CSS en JavaScript, zonder build-stap.
- Opslag in IndexedDB. Elke ingevulde versie bewaart een kopie van het formulier, zodat latere wijzigingen aan het formulier oude invullingen niet breken.
- PDF via [jsPDF](https://github.com/parallax/jsPDF) 2.5.2, lokaal in `vendor/` zodat het offline werkt.
- Service worker (`sw.js`) cachet de app. **Verhoog `CACHE` in `sw.js` bij elke release** zodat gebruikers de nieuwe versie krijgen.

## Lokaal draaien

```sh
python3 -m http.server 8000
```

Open daarna http://localhost:8000.

## Publiceren

GitHub Pages: Settings → Pages → *Deploy from a branch* → `main` / `(root)`.
De app staat dan op https://dabra720.github.io/formulo/.
