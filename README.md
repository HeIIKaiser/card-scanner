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
- `lib/catalog-v2.js` downloads the card list for the chosen game and keeps it on the phone.
- `lib/store.js` keeps scans and photos in the browser's storage on the phone.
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

## Known limits

- `SURE_SCORE` and `SURE_LEAD` in `app.js` are guesses until tested with real photos.
- It does not read the printed set code yet. Reprints with the same picture go to "To check".
- A pile can be limited to one set. A clearly better match from another set still goes to "To check".
- Condition, language and finish are chosen per pile, not recognised.

## Credits and licence

AGPL-3.0, see `LICENSE`. The recognition models (`models/`), `lib/catalog-v2.js`
and the card lists come from [CollectorVision](https://github.com/HanClinto/CollectorVision)
by HanClinto, commit eae6ef9. `recognise.worker.js` is adapted from its web scanner.
`vendor/` is [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.24.3 (MIT).
