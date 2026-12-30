import { Router } from "express";
import { Language, languageOf } from "../lib/language.js";

/** Public pages behind invite links. The Android app opens these links itself once Android has checked `assetlinks.json`. */
export const inviteRouter = Router();

const PACKAGE = "com.abdobahig.catoza";
// SHA-256 of the certificates that sign the app. Add the new one when the signing key changes.
const CERTIFICATES = [
  "88:40:DB:20:20:A8:8D:27:80:D7:32:AC:95:F9:42:28:69:A9:F8:BE:3B:C7:4D:D1:52:81:0B:D9:15:7E:0C:53",
];

inviteRouter.get("/.well-known/assetlinks.json", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.json([
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: PACKAGE, sha256_cert_fingerprints: CERTIFICATES },
    },
  ]);
});

const texts = {
  en: {
    title: "You're invited to a flat on Catoza",
    note: "Shared expenses, shopping and chores with your flatmates.",
    open: "Open in Catoza",
    code: "Or enter this code in the app:",
    missing: "Catoza isn't on this phone yet. Install it, then come back and open this link again.",
    download: "Get the app",
    wrong: "This invite link isn't right",
    wrongNote: "Ask your flatmate to send it again.",
  },
  ar: {
    title: "معاك دعوة لشقة على كاتوزا",
    note: "مصاريف الشقة والمشتريات والمهام، كلها في مكان واحد.",
    open: "افتح في كاتوزا",
    code: "أو اكتب الكود ده في التطبيق:",
    missing: "كاتوزا مش على الموبايل ده لسه. نزّله، وبعدين ارجع افتح اللينك ده تاني.",
    download: "نزّل التطبيق",
    wrong: "لينك الدعوة ده مش صح",
    wrongNote: "اطلب من زميلك في الشقة يبعته تاني.",
  },
};

const page = (language: Language, title: string, note: string, body: string) => `<!DOCTYPE html>
<html lang="${language}" dir="${language === "ar" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<meta property="og:title" content="${title}">
<meta property="og:description" content="${note}">
<style>
:root { --text: #10201b; --muted: #47584f; --card: #ffffffcc; --accent: #065f4b; --on: #fff; --bg: linear-gradient(160deg, #c3eedd, #cfe2fb 55%, #e4f2cf); }
@media (prefers-color-scheme: dark) { :root { --text: #eaf5f0; --muted: #b3c6bd; --card: #ffffff14; --accent: #88dfc6; --on: #00382b; --bg: linear-gradient(160deg, #08281f, #0d2136 55%, #1c2a12); } }
* { box-sizing: border-box; margin: 0; }
body { min-height: 100vh; display: grid; place-items: center; padding: 24px; background: var(--bg) fixed; color: var(--text); font: 17px/1.5 system-ui, sans-serif; }
main { width: 100%; max-width: 420px; padding: 32px 24px; border-radius: 28px; background: var(--card); text-align: center; }
h1 { font-size: 1.5rem; line-height: 1.3; }
p { margin-top: 12px; color: var(--muted); }
a { display: block; margin-top: 24px; padding: 15px; border-radius: 16px; background: var(--accent); color: var(--on); font-weight: 600; text-decoration: none; }
a:focus-visible { outline: 3px solid var(--text); outline-offset: 3px; }
strong { display: block; margin-top: 4px; font: 600 1.7rem ui-monospace, monospace; letter-spacing: .12em; color: var(--text); user-select: all; }
</style>
</head>
<body><main><h1>${title}</h1><p>${note}</p>${body}</main></body>
</html>
`;

/** Says nothing about whether the code works, because anyone can open this page. */
inviteRouter.get("/join/:code", (req, res) => {
  const language = languageOf(req);
  const t = texts[language];
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  res.type("html");
  const code = req.params.code.toUpperCase();
  if (!/^[0-9A-Z]{8}$/.test(code)) {
    res.status(404).send(page(language, t.wrong, t.wrongNote, ""));
    return;
  }
  // Works even where Android hasn't linked this domain to the app, and comes back here if the app isn't installed.
  const back = encodeURIComponent(`https://${req.get("host")}/join/${code}?missing=1`);
  const open = `intent://join/${code}#Intent;scheme=catoza;package=${PACKAGE};S.browser_fallback_url=${back};end`;
  const missing = req.query.missing === undefined ? "" : `<p role="status">${t.missing}</p><a href="/#install">${t.download}</a>`;
  res.send(
    page(language, t.title, t.note, `${missing}<a href="${open}">${t.open}</a><p>${t.code}<strong dir="ltr">${code}</strong></p>`)
  );
});
