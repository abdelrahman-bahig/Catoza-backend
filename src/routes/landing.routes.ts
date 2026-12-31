import { Router } from "express";
import { Language, languageOf } from "../lib/language.js";
import { release } from "../release.js";

/** The public home page, and the app download while Catoza isn't on Google Play. */
export const landingRouter = Router();

/** Always the newest APK. The file itself is static, because a Vercel function can't send more than 4.5 MB. */
landingRouter.get("/download", (_req, res) => res.redirect(302, release.file));

const size = (release.bytes / 1_000_000).toFixed(1);

const texts = {
  en: {
    title: "Catoza: shared expenses and chores for flatmates",
    headline: "Shared expenses, shopping and chores for your flat",
    intro: "Add what you paid, and Catoza works out who owes what.",
    download: "Download for Android",
    facts: `Version ${release.version}, ${size} MB, Android 11 or newer`,
    elsewhere: "Android only. On another device? Open this page on an Android phone.",
    other: "العربية",
    homeAlt: "Catoza's home screen: what you are owed, this month's spending and what needs your attention",
    features: [
      ["balances", "Know who owes what", "Split any bill your way and settle up in a few transfers. You only see your own share.", "The balances screen, with the transfers that settle everything"],
      ["shopping", "One shopping list", "Anyone can add to it. Turn what you buy into a shared expense.", "The shopping screen, with items the flatmates added"],
      ["chores", "Chores that take turns", "Set the order once. Everyone gets a reminder on their turn.", "The chores screen, showing whose turn it is and who is next"],
    ],
    moreTitle: "Also in the app",
    more: ["Receipt photos", "Repeating bills", "InstaPay and Vodafone Cash details", "Notes and polls", "Works offline", "English and Arabic"],
    installTitle: "How to install it",
    installNote: "Catoza isn't on Google Play yet, so Android asks a few more questions.",
    steps: [
      ["Download the file", "If your browser warns you, choose to keep it."],
      ["Open it", "If Android asks, allow your browser to install apps."],
      ["Create your flat", "Invite your flatmates with a link or a code."],
    ],
    updates: "Have version 2.5 or older? Let it sync, then uninstall it before installing this one. After that, the app tells you about new versions.",
    checksum: "SHA-256 of the file",
    sample: "The names and amounts in the screenshots are examples.",
  },
  ar: {
    title: "كاتوزا: مصاريف ومهام الشقة المشتركة",
    headline: "مصاريف الشقة والطلبات والمهام في مكان واحد",
    intro: "سجّل اللي دفعته، وكاتوزا يحسب مين عليه إيه.",
    download: "نزّل التطبيق للأندرويد",
    facts: `إصدار ${release.version}، حجمه ${size} ميجا، لأندرويد 11 أو أحدث`,
    elsewhere: "للأندرويد بس. فاتح من جهاز تاني؟ افتح الصفحة من موبايل أندرويد.",
    other: "English",
    homeAlt: "الشاشة الرئيسية في كاتوزا: اللي ليك، ومصاريف الشهر، والحاجات اللي محتاجة انتباهك",
    features: [
      ["balances", "اعرف مين عليه إيه", "قسّم أي فاتورة بطريقتك، وصفّوا الحساب بكام تحويل. إنت بتشوف نصيبك إنت بس.", "شاشة الحسابات وفيها التحويلات اللي تصفّر حساب الكل"],
      ["shopping", "لستة طلبات واحدة", "أي حد يضيف الناقص، واللي تشتريه حوّله لمصروف مشترك.", "شاشة الطلبات وفيها الحاجات اللي ضافها سكان الشقة"],
      ["chores", "المهام بالدور", "حدد الترتيب مرة واحدة، وكل واحد يوصله تذكير في دوره.", "شاشة المهام وفيها الدور على مين ومين بعده"],
    ],
    moreTitle: "وكمان في التطبيق",
    more: ["صور الفواتير", "الفواتير المتكررة", "بيانات إنستاباي وفودافون كاش", "ملاحظات وتصويتات", "يشتغل من غير نت", "عربي وإنجليزي"],
    installTitle: "إزاي تنزّله",
    installNote: "كاتوزا مش على جوجل بلاي لسه، فأندرويد هيسألك كام سؤال زيادة.",
    steps: [
      ["نزّل الملف", "لو المتصفح حذّرك، اختار إنك تحتفظ بيه."],
      ["افتحه", "لو أندرويد سألك، اسمح للمتصفح يثبّت تطبيقات."],
      ["اعمل شقتك", "ابعت لزمايلك دعوة بلينك أو كود."],
    ],
    updates: "عندك إصدار 2.5 أو أقدم؟ سيبه يتزامن، وبعدين امسحه قبل ما تثبّت ده. بعد كده التطبيق هيقولك لما ينزل إصدار جديد.",
    checksum: "بصمة SHA-256 للملف",
    sample: "الأسماء والمبالغ في الصور أمثلة.",
  },
};

const styles = `
@font-face { font-family: Rubik; src: url(/site/rubik-latin.woff2) format("woff2"); font-weight: 400 700; font-display: swap; }
@font-face { font-family: Rubik; src: url(/site/rubik-arabic.woff2) format("woff2"); font-weight: 400 700; font-display: swap; unicode-range: U+0600-06FF, U+0750-077F, U+FB50-FDFF, U+FE70-FEFC; }
:root { color-scheme: light; --sage: #8ea996; --cream: #f6f5f0; --deep: #05483b; --ink: #10201b; }
* { box-sizing: border-box; margin: 0; min-width: 0; }
body { background: var(--cream); color: var(--ink); font: 17px/1.6 Rubik, system-ui, sans-serif; overflow-x: clip; }
.band { padding-inline: max(16px, calc((100vw - 1120px) / 2)); }
h1, h2, h3 { font-weight: 600; line-height: 1.15; text-wrap: balance; }
[dir=rtl] :is(h1, h2, h3) { line-height: 1.35; }
h1 { font-size: clamp(2.1rem, 5vw, 3.25rem); }
h2 { font-size: clamp(1.6rem, 3.4vw, 2.25rem); }
h3 { font-size: 1.2rem; }
p { max-width: 58ch; }
a { color: inherit; }
a:focus-visible, summary:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; border-radius: 6px; }
header { display: flex; align-items: center; justify-content: space-between; padding-block: 16px; background: var(--sage); }
header b { display: flex; align-items: center; gap: 4px; font-size: 1.35rem; font-weight: 600; }
header img { width: 60px; height: 60px; }
header a { padding: 10px; min-height: 44px; }
.hero { display: grid; grid-template-columns: 1.05fr 1fr; align-items: center; gap: 24px 48px; background: var(--sage); overflow: clip; }
.hero > div:first-child { padding-block: 40px 64px; }
.hero p { margin-top: 18px; }
.intro { font-size: 1.15rem; }
.get { display: inline-block; margin-top: 28px; padding: 16px 28px; border-radius: 18px; background: var(--deep); color: #fff; font-size: 1.1rem; font-weight: 600; text-decoration: none; }
.get:hover { background: #033329; }
.hero .facts { margin-top: 12px; font-weight: 500; }
.hero .elsewhere { font-size: .95rem; }
.house { position: relative; align-self: end; height: 560px; }
.house svg { position: absolute; top: 0; inset-inline: 0; width: 100%; height: auto; overflow: visible; }
.phone { display: block; border: 8px solid #17211d; border-radius: 40px; background: #17211d; }
.house .phone { position: absolute; top: 118px; left: 50%; width: 268px; height: auto; transform: translateX(-50%); }
.features { display: grid; grid-template-columns: repeat(3, 1fr); gap: 40px 32px; padding-block: 72px; }
.features article { display: flex; flex-direction: column; }
.features h2 { font-size: 1.5rem; }
.features p { margin: 10px 0 24px; }
.crop { height: 400px; margin-top: auto; padding: 32px 32px 0; border-radius: 28px; background: #d5dfd6; overflow: hidden; }
.crop .phone { width: 100%; max-width: 270px; height: auto; margin-inline: auto; border-width: 7px; border-radius: 34px; }
.more { padding-block: 0 72px; }
.more ul { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0 32px; margin-top: 20px; padding: 0; list-style: none; }
.more li { padding-block: 14px; border-top: 1px solid #c3cec5; font-weight: 500; }
.install { padding-block: 72px; background: var(--deep); color: #fff; }
.install > p { margin-top: 12px; }
.install a:focus-visible, .install summary:focus-visible { outline-color: #fff; }
.install ol { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px; margin-block: 36px; padding: 0; list-style: none; counter-reset: step; }
.install li { counter-increment: step; }
.install li::before { content: counter(step); display: grid; place-items: center; width: 44px; height: 44px; margin-bottom: 14px; border-radius: 14px; background: #b5ebda; color: var(--deep); font-size: 1.25rem; font-weight: 700; }
.install li p { margin-top: 6px; }
.install .get { margin-block: 0 24px; background: #fff; color: var(--deep); }
.install .get:hover { background: #b5ebda; }
summary { padding-block: 12px; cursor: pointer; }
code { display: block; direction: ltr; text-align: start; font-size: .9rem; overflow-wrap: anywhere; }
footer { padding-block: 28px; font-size: .95rem; }
@media (max-width: 820px) {
  .hero, .features, .install ol { grid-template-columns: minmax(0, 1fr); }
  .hero > div:first-child { padding-block: 12px 0; }
  .house { width: 100%; max-width: 400px; height: 400px; margin-inline: auto; }
  .house .phone { width: 236px; top: 104px; }
  .features, .install { padding-block: 48px; }
  .features article { display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr auto auto 1fr; column-gap: 32px; }
  .features h2 { grid-row: 2; }
  .features p { grid-row: 3; }
  .features p { margin-bottom: 0; }
  .crop { grid-column: 2; grid-row: 1 / -1; height: 300px; margin: 0; padding: 24px 24px 0; }
  .more { padding-bottom: 48px; }
  .more ul { grid-template-columns: 1fr 1fr; }
  .install ol { gap: 24px; margin-block: 28px; }
  .install li { display: grid; grid-template-columns: 44px minmax(0, 1fr); column-gap: 16px; }
  .install li::before { grid-row: span 2; margin: 0; }
  .install li p { margin-top: 4px; }
}
@media (max-width: 560px) {
  body { font-size: 16px; }
  .hero p { margin-top: 12px; }
  .intro { font-size: 1.1rem; }
  .get { display: block; margin-top: 22px; text-align: center; }
  .house { height: 340px; }
  .features { gap: 36px; padding-block: 40px; }
  .features article { display: block; }
  .crop { height: 250px; margin-top: 18px; }
  .more { padding-bottom: 40px; }
  .more ul { gap: 0 16px; margin-top: 14px; }
  .more li { padding-block: 10px; font-size: .95rem; line-height: 1.4; }
  .install { padding-block: 40px; }
}
/* Phones held sideways: keep the picture beside the text, so the download button stays on screen. */
@media (max-width: 960px) and (max-height: 480px) and (orientation: landscape) {
  .hero { grid-template-columns: 1.2fr 1fr; align-items: start; }
  .hero > div:first-child { padding-block: 0 24px; }
  header { padding-block: 4px; }
  h1 { font-size: 1.8rem; }
  .get { margin-top: 16px; }
}
`;

const picture = (language: Language, name: string, alt: string, lazy = true) =>
  `<img class="phone" src="/site/${language}-${name}.webp" width="640" height="1422" alt="${alt}"${lazy ? ' loading="lazy"' : ""}>`;

function page(language: Language, origin: string) {
  const t = texts[language];
  const other = language === "ar" ? "en" : "ar";
  const button = `<a class="get" href="/download">${t.download}</a>`;
  return `<!DOCTYPE html>
<html lang="${language}" dir="${language === "ar" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.title}</title>
<meta name="description" content="${t.intro}">
<meta name="theme-color" content="#8ea996">
<meta property="og:title" content="${t.title}">
<meta property="og:description" content="${t.intro}">
<meta property="og:image" content="${origin}/site/share.jpg">
<link rel="icon" href="/site/icon.png">
<style>${styles}</style>
</head>
<body>
<header class="band"><b><img src="/site/icon.png" width="60" height="60" alt="">${language === "ar" ? "كاتوزا" : "Catoza"}</b><a href="/?lang=${other}" lang="${other}" hreflang="${other}">${t.other}</a></header>
<main>
<section class="band hero">
<div>
<h1>${t.headline}</h1>
<p class="intro">${t.intro}</p>
${button}
<p class="facts">${t.facts}</p>
<p class="elsewhere">${t.elsewhere}</p>
</div>
<div class="house">
<svg viewBox="0 0 460 560" aria-hidden="true"><path fill="#f6f5f0" d="M208 22q22-19 44 0l194 166q18 16 8 36-8 16-28 16h-8v700H42V240h-8q-20 0-28-16-10-20 8-36z"/></svg>
${picture(language, "home", t.homeAlt, false)}
</div>
</section>
<section class="band features">
${t.features.map(([name, title, text, alt]) => `<article><h2>${title}</h2><p>${text}</p><div class="crop">${picture(language, name, alt)}</div></article>`).join("\n")}
</section>
<section class="band more"><h2>${t.moreTitle}</h2><ul>${t.more.map((item) => `<li>${item}</li>`).join("")}</ul></section>
<section class="band install" id="install">
<h2>${t.installTitle}</h2>
<p>${t.installNote}</p>
<ol>${t.steps.map(([title, text]) => `<li><h3>${title}</h3><p>${text}</p></li>`).join("")}</ol>
${button}
<p>${t.updates}</p>
<details><summary>${t.checksum}</summary><code>${release.sha256}</code></details>
</section>
</main>
<footer class="band"><p>${t.sample}</p></footer>
</body>
</html>
`;
}

landingRouter.get("/", (req, res) => {
  const host = req.get("host") ?? "";
  // The host comes from the request, so anything that isn't a plain host name stays out of the page.
  const origin = /^[\w.-]+(:\d+)?$/.test(host) ? `${req.protocol}://${host}` : "";
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  res.type("html").send(page(languageOf(req), origin));
});
