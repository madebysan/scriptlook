<h1>Scriptlook</h1>

<p>Turn a screenplay into a visual deck.<br>
Tone, characters, locations, storyboards and posters from one script, with your own API keys.</p>

<p>
  <img src="https://img.shields.io/badge/Next.js-000000" alt="Next.js">
  <img src="https://img.shields.io/badge/React-61dafb" alt="React">
  <img src="https://img.shields.io/badge/TypeScript-3178c6" alt="TypeScript">
  <img src="https://img.shields.io/badge/Tailwind-38bdf8" alt="Tailwind">
</p>

<p><a href="https://www.scriptlook.com">See the demo gallery</a></p>

![The Scriptlook demo gallery with example decks across several genres](docs/images/scriptlook-demo-gallery.webp)

Scriptlook turns a screenplay or treatment into an editable visual deck, for students, first-time filmmakers and small teams building an early pitch.

- A PDF, FDX or TXT script becomes tone, cast, locations, storyboards and posters.
- It runs on your own API keys, with no account to create.
- You can edit any section in the browser, then print the deck or save it as a PDF.

It also makes first-pass planning views (a breakdown, a suggested schedule, a shoot plan and a shoot brief). It isn't a production management tool: no budgets, no crew scheduling, no tracking. Every section, with examples, is in [docs/what-it-makes.md](docs/what-it-makes.md).

## How it works

Your OpenAI or Claude key turns the screenplay into structured scenes, characters, locations and props. Claude, OpenAI, DeepSeek or Gemini then write the sections you pick, and a fal.ai key, if you add one, generates portraits, locations, props, storyboards and posters. Regenerate any part you don't like, then open the print view to print the deck or save it as a PDF.

## Privacy

There's no database or analytics. Your keys and the active project stay in the browser's `localStorage`, PDFs are parsed in the browser, and generation sends the extracted text only to the providers you picked. Check their pricing and data policies before sending material you don't own. Generated deck text is also cached in a `.cache/` folder next to the app, so repeating a run on the same breakdown doesn't call the provider twice; delete the folder any time. The hosted site at scriptlook.com shows example decks only and accepts no uploads or keys.

When a project save fails, keep the tab open. Use **Download project** to keep a private JSON copy of your current breakdown, documents, edits and image links. The copy is for recovery and inspection. It does not include provider settings or separate image files. Free up browser storage and choose **Retry save** before printing or reloading. **Start over** clears the active browser project. To clear generated text on disk too, remove the local `.cache/` folder separately.

## Install

You need Node.js 20.9 or newer and an OpenAI or Claude key. Run `npm install` and `npm run dev`, open http://localhost:3000, and add your keys in **Settings**. A TMDB key is optional, for poster thumbnails of film and soundtrack references. This product uses the TMDB API but is not endorsed or certified by TMDB.

Before a pull request, run `npm test`, `npm run typecheck`, `npm run lint` and `npm run build`. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

---

[MIT](LICENSE)

Made by [santiagoalonso.com](https://santiagoalonso.com)
