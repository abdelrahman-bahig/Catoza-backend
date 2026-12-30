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
    intro: "Add what you paid and Catoza works out what you owe and what you're owed. Everyone sees the bills, but only their own share.",
    download: "Download for Android",
    facts: `Version ${release.version}, ${size} MB, Android 11 or newer`,
    elsewhere: "On a computer or iPhone? Open this page on an Android phone. There is no iPhone version.",
    other: "العربية",
    homeAlt: "Catoza's home screen: what you are owed, this month's spending and what needs your attention",
    features: [
      ["balances", "See what you owe, and what you're owed", "Split a bill equally, by percentage, by shares or by exact amounts. Catoza finds the few transfers that bring everyone to zero, and a payment counts once the person who received it confirms.", "The balances screen, with the transfers that settle everything"],
      ["shopping", "One shopping list for everyone", "Anyone can add what's missing. Tick things off as you buy them, then turn them into a shared expense.", "The shopping screen, with items the flatmates added"],
      ["chores", "Chores that take turns", "Set the order once. When someone finishes a chore, it passes to the next person, with a reminder when it's due.", "The chores screen, showing whose turn it is and who is next"],
    ],
    moreTitle: "Also in the app",
    more: ["Receipt photos on expenses", "Rent and other repeating bills", "InstaPay and Vodafone Cash details, ready to copy", "Notes and polls for the flat", "Works offline and syncs later", "English and Arabic, light and dark"],
    installTitle: "How to install it",
    installNote: "Catoza isn't on Google Play yet, so Android asks you a few more questions than usual.",
    steps: [
      ["Download the file", "If your browser warns about this type of file, choose to keep it."],
      ["Open it and allow the install", "Android may ask to let your browser install apps. Turn that on, then go back. You can turn it off again afterwards."],
      ["Install and create your flat", "Invite your flatmates with a link or a code from the app."],
    ],
    updates: "The app doesn't update by itself for now. To get a newer version, come back here and install it over the old one.",
    checksum: "SHA-256 of the file, if you want to check it",
    sample: "The names and amounts in the screenshots are examples.",
  },
  ar: {
    title: "كاتوزا: مصاريف ومهام الشقة المشتركة",
    headline: "مصاريف الشقة والطلبات والمهام في مكان واحد",
    intro: "سجّل اللي دفعته، وكاتوزا يحسب اللي ليك واللي عليك. الكل يشوف الفواتير، بس كل واحد يشوف نصيبه هو بس.",
    download: "نزّل التطبيق للأندرويد",
    facts: `إصدار ${release.version}، حجمه ${size} ميجا، لأندرويد 11 أو أحدث`,
    elsewhere: "فاتح من كمبيوتر أو آيفون؟ افتح الصفحة دي من موبايل أندرويد. مفيش نسخة للآيفون.",
    other: "English",
    homeAlt: "الشاشة الرئيسية في كاتوزا: اللي ليك، ومصاريف الشهر، والحاجات اللي محتاجة انتباهك",
    features: [
      ["balances", "اعرف اللي ليك واللي عليك", "قسّم الفاتورة بالتساوي أو بالنسبة أو بالحصص أو بمبالغ محددة. كاتوزا يطلّع أقل تحويلات تصفّر حساب الكل، والتحويل يتحسب لما اللي استلمه يأكده.", "شاشة الحسابات وفيها التحويلات اللي تصفّر حساب الكل"],
      ["shopping", "لستة طلبات واحدة للكل", "أي حد يضيف الناقص. علّم على الحاجة لما تشتريها، وبعدين حوّلها لمصروف مشترك.", "شاشة الطلبات وفيها الحاجات اللي ضافها سكان الشقة"],
      ["chores", "المهام بالدور", "حدد الترتيب مرة واحدة. لما حد يخلّص مهمته تروح للي بعده، ويوصله تذكير في ميعادها.", "شاشة المهام وفيها الدور على مين ومين بعده"],
    ],
    moreTitle: "وكمان في التطبيق",
    more: ["صور الفواتير مع المصاريف", "الإيجار والفواتير المتكررة", "بيانات إنستاباي وفودافون كاش جاهزة للنسخ", "ملاحظات وتصويتات للشقة", "يشتغل من غير نت ويتزامن بعدين", "عربي وإنجليزي، فاتح وغامق"],
    installTitle: "إزاي تنزّله",
    installNote: "كاتوزا مش على جوجل بلاي لسه، فأندرويد هيسألك كام سؤال زيادة.",
    steps: [
      ["نزّل الملف", "لو المتصفح حذّرك من نوع الملف، اختار إنك تحتفظ بيه."],
      ["افتحه واسمح بالتثبيت", "ممكن أندرويد يطلب تسمح للمتصفح يثبّت تطبيقات. فعّلها وارجع. وتقدر تقفلها تاني بعد كده."],
      ["ثبّته واعمل شقتك", "ابعت لزمايلك دعوة بلينك أو كود من التطبيق."],
    ],
    updates: "التطبيق مش بيتحدّث لوحده دلوقتي. عشان تاخد إصدار أحدث، ارجع هنا وثبّته فوق القديم.",
    checksum: "بصمة SHA-256 للملف، لو حابب تتأكد منه",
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
