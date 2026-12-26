/**
 * Does the customer ask for a person? Meta lets a machine answer only with a clear way out of it.
 * The phrases are those of omni-ai's `runtime/human_request.py` that hold a want or a request next to a
 * person. The person alone ("موظف") does not count here: it may be the answer to the flow's question.
 */
import { normalize } from './match.js';

const CLAUSE = /[.!?؟،,;\n[\]]+/;
const NEGATORS = new Set(['مش', 'مو', 'مب', 'لا', 'ما', 'بدون', 'msh', 'mesh', 'mish', 'not', 'dont', 'no']);

const EN_PERSON =
  '(?:(?:a|an|the|your|some) )?(?:(?:real|live|actual) )?' +
  '(?:human(?: agent| being)?|person|agent|representative|someone|somebody|' +
  'customer (?:service|support)(?: agent)?|support (?:agent|team))';
// "الي" (to) loses its first two letters in normalize.
// After "talk to" or "transfer me to". "لحد" also means "until", so a bare want takes no person this way.
const AR_PERSON =
  '(?:(?:ل|لل|مع |ي |علي )?(?:حد|موظف|موظفه|احد موظفي|احد موظفين|انسان|بني ادم|شخص حقيقي|مسيول|مسوول|خدمه عملاء))';
// What may follow a word that can also mean something else.
const AR_END =
  '(?=$| (?:لو سمحت|لو ممكن|من فضلك|من فضلكم|دلوقتي|ان|حالا|ضروري|خدمه عملاء|دعم|يكلمني|يرد|يساعدني|يتواصل)(?:$| ))';
// "وكيل" is also a dealer ("وكيل معتمد", "وكيل سيارات").
const AR_LAST = `(?:(?:ل|لل|مع |ي |علي )?(?:وكيل|وكلاء|احد وكلاء|احد)${AR_END})`;
// After a bare want: "محتاج حد يوصل الاوردر" and "عايز موظف استقبال" want something else.
const AR_DIRECT =
  '(?:انسان|بني ادم|شخص حقيقي|(?:حد من )?خدمه عملاء|' +
  `(?:حد|ل?(?:موظف|موظفه|مسيول|مسوول|احد موظفي|احد موظفين|وكيل|وكلاء|احد وكلاء|احد))${AR_END})`;
const AR_WANT = '(?:عايز|عايزه|عاوز|عاوزه|محتاج|محتاجه|اريد|ابغي|ابي|حابب|حابه|نفسي|ممكن)';
const AR_TALK = '(?:اكلم|اتكلم|تحدث|اتواصل|تواصل|كلم)';
const FR_WANT = '(?:3ayez|3ayz|3ayza|3awez|3awz|3awza|me7tag|mehtag|m7tag|momken|nefsy)';
const FR_TALK = '(?:akalem|akallem|atkalem|atkallem|a2alem|aklem)';
const FR_PERSON =
  '(?:(?:le |ma3 |m3 )?(?:7ad|had|mowazaf|mowzaf|mwazaf|insan|ensan|bani adam|' +
  'customer service|(?:5|kh)edmet (?:el ?)?3omala))';

const REQUESTS = [
  `(?:(?:i )?(?:want|need|wanna|would like)(?: to)? )?(?:talk|speak|chat) (?:to|with) ${EN_PERSON}`,
  `(?:connect|transfer) me (?:to|with) ${EN_PERSON}`,
  'i (?:want|need) (?:(?:a|an) )?(?:human(?: agent)?|real person|live agent|representative|agent)',
  // "ask for a person" is how our own notice says it.
  '(?:(?:i )?(?:want|need|wanna|would like)(?: to)? )?(?:ask for |want |need )(?:a|the) (?:real )?person(?=$| (?:please|now))',
  `${AR_WANT} (?:${AR_TALK} (?:مع )?(?:${AR_PERSON}|${AR_LAST})|(?:مع )?${AR_DIRECT})`,
  `(?:حولني|وصلني) (?:${AR_PERSON}|${AR_LAST})`,
  // The leading want is part of the match, so "مش عايز حد يكلمني" reads as negated.
  `(?:${AR_WANT} )?(?:خلي )?حد (?:يكلمني|يتواصل معايا|يرد عليا)`,
  `${FR_WANT} (?:${FR_TALK} )?${FR_PERSON}`,
  `(?:7awelny|hawelny|kalemny) ${FR_PERSON}`,
].map((pattern) => new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'u'));

export function asksForPerson(text: string): boolean {
  return text.split(CLAUSE).some((clause) => {
    const words = normalize(clause.replace(/['’]/g, ''));
    return REQUESTS.some((pattern) => {
      const found = pattern.exec(words);
      // "مش عايز اكلم موظف", "I don't want to talk to a human".
      return found !== null && !NEGATORS.has(words.slice(0, found.index).trim().split(' ').at(-1)!);
    });
  });
}
