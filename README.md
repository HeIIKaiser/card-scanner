# Card scanner

A web page that turns a phone above a card slide into a scanner. Drop a card,
wait for the beep, drop the next. Results are saved as an Excel file.

It needs no build step or server. Host the folder on any static web host with
https (phones only allow the camera on https pages) and open it in the browser.
It works in any folder. On Apache hosting, upload the hidden `.htaccess` file too.
The `test` folder and `.nojekyll` are not needed there.

Scans are stored per web address, so moving the page to another address starts
with an empty list. Export first.

## How it works

- `lib/drop-detector.js` watches a tiny copy of the video and reports when a new card lies still.
- `app.js` keeps the sharpest of three frames, stores the scan and runs the screens.
- `recognise.worker.js` finds the card, straightens it and compares it with the card list.
- `lib/same-card.js` tells a moved phone from another copy of the same card, by whether the pile around the card shifted.
- `lib/catalog-v2.js` downloads the card list for the chosen game and keeps it on the phone.
- `lib/store.js` keeps scans and photos in the browser's storage on the phone.
- `lib/drive.js` sends everything to Google Drive.
- `lib/xlsx.js` writes the Excel file and `lib/zip.js` packs the photos.

## Installing and updating on a server with SSH

Same layout as on Websupport for the other apps: the code in `~/apps`, and the
subdomain's folder as a link to it. Create the subdomain first, then:

```bash
mkdir -p ~/apps && cd ~/apps
git clone https://github.com/HeIIKaiser/card-scanner.git
mv ~/arpo.cc/sub/tcgscanner ~/tcgscanner-placeholder-backup
cd ~/arpo.cc/sub && ln -s ../../apps/card-scanner tcgscanner
```

To update:

```bash
cd ~/apps/card-scanner && bash deploy/update.sh
```

## Google Drive

"Send to Google Drive" needs a one-time setup, done with the Google account whose Drive is used:

1. [Enable the Google Drive API](https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com) in a new project.
2. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), fill in the app name and email. As audience choose
   Personal: only your own account can sign in, and Google asks for no review.
3. Under [Clients](https://console.cloud.google.com/auth/clients), create a client of type "Web application" and add the page's
   address (for example `https://tcgscanner.arpo.cc`, without a slash at the end) under "Authorized JavaScript origins".
4. Put the client ID in `config.js`. The client secret is not used.

## Known limits

- The match limits at the top of `app.js` and `recognise.worker.js` were set from two small tests with real cards.
- It does not read the printed set code yet. Reprints with the same picture go to "To check".
- A pile can be limited to one set. A clearly better match from another set still goes to "To check".
- Condition, language and finish are chosen per pile, not recognised.

## Credits and licence

AGPL-3.0, see `LICENSE`. The recognition models (`models/`), `lib/catalog-v2.js`
and the card lists come from [CollectorVision](https://github.com/HanClinto/CollectorVision)
by HanClinto, commit eae6ef9. `recognise.worker.js` is adapted from its web scanner.
`vendor/` is [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.24.3 (MIT).
