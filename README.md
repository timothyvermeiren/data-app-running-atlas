# Timothy's Running Atlas — static copy

The Tableau data app *Timothy – Running Data App – Advanced* (Atlas, Running Art, Rhythm Art), hosted as a static
page so it can be embedded in Tableau Public, which can't run data apps itself.

**Live:** https://timothyvermeiren.github.io/data-app-running-atlas/

| View | URL |
| --- | --- |
| Atlas | `…/data-app-running-atlas/?mode=atlas` |
| Running Art | `…/data-app-running-atlas/?mode=art` |
| Rhythm Art | `…/data-app-running-atlas/?mode=rhythm` |

## How it works

The app code (`src/app.js`, `art.js`, `rhythm.js`, `poster.js`, `geodata.js`) is the same as in Tableau.
`src/static-host.js` stands in for the Tableau Extensions API: the app asks its usual VizQL queries and gets
answers from `data/running-snapshot.json`. Queries are matched by a canonical key (`src/snapshot.js`) that the
Tableau-side export uses too, so the snapshot always answers exactly what the app asks.

## Refreshing the data

1. Open the app on Penguin (any of the three sheets) and click **⤓ Export snapshot** (bottom right).
2. Replace `data/running-snapshot.json` with the downloaded file and push.

A scheduled refresh (GitHub Action or n8n running the same queries) can replace step 1–2 later.

## Embedding in Tableau Public

Add a **Web Page** object to a dashboard and point it at one of the view URLs above. The view switcher hides
itself when embedded. Poster export works best from the standalone page (browsers may block downloads from
embedded frames).
