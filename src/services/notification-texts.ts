/** What notifications say, in each language the app has. */
export const LANGUAGES = ["en", "ar"] as const;
export type Language = (typeof LANGUAGES)[number];

type Text = { title: string; body: string };

/** Values arrive ready to show: see `isolate`. */
export interface Texts {
  someone: string;
  expenseCreated(actor: string, expense: string, amount: string): Text;
  expenseChanged(actor: string, expense: string, amount: string): Text;
  expenseCancelled(actor: string, expense: string, amount: string): Text;
  expenseDisputed(actor: string, expense: string, amount: string): Text;
  disputeResolved(actor: string, expense: string, amount: string): Text;
  commentAdded(actor: string, expense: string): Text;
  recurringAdded(expense: string, amount: string, times: number): Text;
  paymentToConfirm(payer: string, amount: string): Text;
  /** `recipient` is null when the recipient is the one who recorded it. */
  paymentRecorded(actor: string, recipient: string | null, amount: string): Text;
  paymentConfirmed(actor: string, amount: string): Text;
  paymentWithdrawn(actor: string, amount: string): Text;
  paymentRejected(actor: string, amount: string): Text;
  noteReceived(actor: string): Text;
  choreAssigned(chore: string, due: string): Text;
  choreDue(chore: string): Text;
  pollCreated(actor: string, question: string): Text;
  memberJoined(member: string, household: string): Text;
}

const en: Texts = {
  someone: "Someone",
  expenseCreated: (actor, expense, amount) => ({ title: "New expense", body: `${actor} added ${expense}, ${amount}` }),
  expenseChanged: (actor, expense, amount) => ({
    title: "Expense changed",
    body: `${actor} changed ${expense}, now ${amount}`,
  }),
  expenseCancelled: (actor, expense, amount) => ({
    title: "Expense cancelled",
    body: `${actor} cancelled ${expense}, ${amount}`,
  }),
  expenseDisputed: (actor, expense, amount) => ({
    title: "Expense disputed",
    body: `${actor} disputed ${expense}, ${amount}`,
  }),
  disputeResolved: (actor, expense, amount) => ({
    title: "Dispute resolved",
    body: `${actor} resolved the dispute about ${expense}, ${amount}`,
  }),
  commentAdded: (actor, expense) => ({ title: "New comment", body: `${actor} commented on ${expense}` }),
  recurringAdded: (expense, amount, times) => ({
    title: "Recurring bill added",
    body: `${expense}, ${times > 1 ? `${times} × ` : ""}${amount}`,
  }),
  paymentToConfirm: (payer, amount) => ({ title: "Payment to confirm", body: `${payer} paid you ${amount}` }),
  paymentRecorded: (actor, recipient, amount) => ({
    title: "Payment recorded",
    body: `${actor} recorded that you paid ${recipient ?? "them"} ${amount}`,
  }),
  paymentConfirmed: (actor, amount) => ({
    title: "Payment confirmed",
    body: `${actor} confirmed your payment of ${amount}`,
  }),
  paymentWithdrawn: (actor, amount) => ({
    title: "Payment withdrawn",
    body: `${actor} withdrew the payment of ${amount}`,
  }),
  paymentRejected: (actor, amount) => ({
    title: "Payment rejected",
    body: `${actor} rejected your payment of ${amount}`,
  }),
  noteReceived: (actor) => ({ title: "New note for you", body: `${actor} left you a note` }),
  choreAssigned: (chore, due) => ({ title: "Your next chore", body: `${chore}, due ${due}` }),
  choreDue: (chore) => ({ title: "Your chore is due today", body: chore }),
  pollCreated: (actor, question) => ({ title: "New poll", body: `${actor} asks: ${question}` }),
  memberJoined: (member, household) => ({ title: "New flatmate", body: `${member} joined ${household}` }),
};

/** Egyptian Arabic with the app's own words. Nouns stand in for verbs that would need the person's gender. */
const ar: Texts = {
  someone: "حد من الشقة",
  expenseCreated: (actor, expense, amount) => ({ title: "مصروف جديد", body: `${expense}، ${amount}. التسجيل من ${actor}` }),
  expenseChanged: (actor, expense, amount) => ({
    title: "مصروف اتعدّل",
    body: `${expense} بقى ${amount}. التعديل من ${actor}`,
  }),
  expenseCancelled: (actor, expense, amount) => ({
    title: "مصروف اتلغى",
    body: `${expense}، ${amount}. الإلغاء من ${actor}`,
  }),
  expenseDisputed: (actor, expense, amount) => ({
    title: "اعتراض على مصروف",
    body: `اعتراض من ${actor} على ${expense}، ${amount}`,
  }),
  disputeResolved: (actor, expense, amount) => ({
    title: "الاعتراض اتحل",
    body: `${expense}، ${amount}. الحل من ${actor}`,
  }),
  commentAdded: (actor, expense) => ({ title: "تعليق جديد", body: `تعليق من ${actor} على ${expense}` }),
  recurringAdded: (expense, amount, times) => ({
    title: "مصروف متكرر اتسجل",
    body: `${expense}، ${amount}${times > 1 ? ` × ${times}` : ""}`,
  }),
  paymentToConfirm: (payer, amount) => ({ title: "تحويل مستني تأكيدك", body: `${amount} من ${payer}` }),
  paymentRecorded: (actor, recipient, amount) => ({
    title: "اتسجل تحويل منك",
    body: recipient ? `${amount} إلى ${recipient}. التسجيل من ${actor}` : `${amount} إلى ${actor}`,
  }),
  paymentConfirmed: (actor, amount) => ({ title: "التحويل اتأكد", body: `${amount}. التأكيد من ${actor}` }),
  paymentWithdrawn: (actor, amount) => ({ title: "التحويل اتسحب", body: `${amount} من ${actor}` }),
  paymentRejected: (actor, amount) => ({ title: "التحويل اترفض", body: `${amount}. الرفض من ${actor}` }),
  noteReceived: (actor) => ({ title: "ملاحظة جديدة ليك", body: `ملاحظة من ${actor}` }),
  choreAssigned: (chore, due) => ({ title: "مهمتك الجاية", body: `${chore}، المعاد ${due}` }),
  choreDue: (chore) => ({ title: "معاد مهمتك النهارده", body: chore }),
  pollCreated: (actor, question) => ({ title: "تصويت جديد", body: `سؤال من ${actor}: ${question}` }),
  memberJoined: (member, household) => ({ title: "ساكن جديد في الشقة", body: `${member} في ${household} دلوقتي` }),
};

const TEXTS: Record<Language, Texts> = { en, ar };
/** Same dates and digits as the app. */
const LOCALES: Record<Language, string> = { en: "en-GB", ar: "ar-EG-u-nu-latn" };

/** Keeps a name, title or amount in one piece when Arabic and Latin text share a line. */
const isolate = (text: string) => `\u2068${text}\u2069`;

/** Builds a message in one language from plain values. */
export class Writer {
  readonly say: Texts;

  constructor(readonly language: Language) {
    this.say = TEXTS[language];
  }

  /** Something a person typed. A missing name becomes "Someone". */
  text(value: string | undefined): string {
    return isolate(value ?? this.say.someone);
  }

  /** `formatted` is from formatMoney. */
  money(formatted: string): string {
    return isolate(this.language === "ar" ? formatted.replace(/ EGP$/, " ج.م") : formatted);
  }

  day(date: Date, timeZone: string): string {
    const format = { timeZone, weekday: "short", day: "numeric", month: "short" } as const;
    return isolate(new Intl.DateTimeFormat(LOCALES[this.language], format).format(date));
  }
}

export const writerFor = (language: string) => new Writer(language === "ar" ? "ar" : "en");
