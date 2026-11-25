import type { StoryImage } from '../ui/storyArt';

/**
 * The beginning (docs/design.md, «Пролог»; docs/season-1998.md): the train home, then May 1998, Timur
 * two days back from the army, the grandfather leaving today on a work voucher (a sanatorium near
 * Ufa, then a week with his sister). Nobody else can stand in for him. Then the first
 * morning in the yard in Urmanly (FirstMorning.ts): Timur drives the grandfather to Klyuchevsk, to
 * the Ufa bus, and the grandfather shows him the way and the van on it. The bus goes from the post
 * office: PostOfficeHiring stages the hiring at Zinaida's desk with the grandfather beside Timur,
 * the signature, first route sheet and the grandfather's notebook. The illustrated door pages below
 * remain legacy material; the first morning now uses the in-engine scene.
 */
export interface PrologueHooks {
  page(eyebrow: string, text: string, opts?: { title?: string; speaker?: string; options?: string[]; pick?: (i: number) => void; skip?: () => void; image?: StoryImage; step?: [number, number] }): void;
  /** Over: the first morning, at home. */
  finish(): void;
}
type Page = PrologueHooks['page'];

const KARTATAY = 'Картатай';
export const TRAIN_OPENING = {
  setting: 'Башкортостан · Май 1998',
  lines: [
    'Тимуру двадцать, он едет домой из армии.',
    'В июле собирается поступать в Уфу — впереди два месяца до экзаменов.',
  ],
};
/** The film camera's date on the prints: the first working morning. */
const FIRST_DAY = '’98 5 6';
/** The pictures (src/assets/story/README.md lists them for whoever draws them). */
const ART: Record<string, StoryImage> = {
  urmanly: { id: 'urmanly', brief: 'Двор в Урманлы майским утром, после дождя: синий с жёлтым почтовый вездеход у ворот, черёмуха в цвету у палисадника, солнце над ельником. Картатай с палкой и авоськой (банка мёда, пирожки, путёвка в санаторий), өләсәй на крыльце в платке, Тимур в армейской «афганке» без погон у кабины.', date: FIRST_DAY },
  farewell: { id: 'farewell', brief: 'Крыльцо почты в Ключевске, майское утро, мокрый асфальт: картатай в кепке и сером пиджаке, палка, авоська с банкой мёда и путёвкой; рядом вездеход, у двери — Зинаида Павловна в синем халате.', date: FIRST_DAY },
  notebook: { id: 'notebook', brief: 'Потёртый блокнот на резинке в загорелой ладони: адреса карандашом, пометки «злая собака», «пенсию — в руки»; рядом очки деда.', date: FIRST_DAY },
  zinaida: { id: 'zinaida', portrait: true, brief: 'Зинаида Павловна, 55 лет: химическая завивка, очки, синий форменный халат; на стойке — связка ключей.', date: FIRST_DAY },
};

/** Pages at the post office door the first morning: the goodbye, then Zinaida's (`keysPage`). */
const DOOR_PAGES = 3;

/**
 * The first morning at the post office: the Ufa bus leaves from here. The grandfather's last word,
 * his notebook of addresses, and he stays on the porch to wait for it; then `done` (the keys).
 */
export function farewellPages(page: Page, done: () => void): void {
  const ch = 'Первое утро · Ключевск, у почты';
  page(ch, 'Ну вот и довёз, улым. Автобус в десять — посижу у Зинаиды, чаю попью. Ты не жди: почта ждать не будет. Машину береги, людей уважай, Кузьмину не суй. Звонить буду сюда, по межгороду.', {
    title: 'Проводы', image: ART.farewell, speaker: KARTATAY, step: [1, DOOR_PAGES],
    options: ['Счастливой путёвки, картатай. Всё сделаю', 'Обнять деда'],
    pick: (i) => page(ch, `${i === 1
      ? 'Обнялись. От пиджака пахнет папиросами и яблоками от өләсәй. Дед кашлянул в кулак'
      : 'Дед кивнул, помолчал'} и достал из нагрудного кармана потёртый блокнот на резинке: «Тут все мои адреса. Кто где живёт, у кого собака злая, кому пенсию — в руки. Тридцать лет писал. Теперь твой».`, {
      title: 'Блокнот', image: ART.notebook, step: [2, DOOR_PAGES],
      options: ['Взять блокнот'],
      pick: () => done(),
    }),
  });
}

/** Then Zinaida Pavlovna and the keys, and `done` (the route sheet). */
export function keysPage(page: Page, done: () => void): void {
  page('Первое утро · отделение связи', 'Ну, Тимур. Урал-агай за тебя поручился, а я его тридцать лет знаю. Вот ключи от вездехода — временно, пока он по путёвке. Месяц в санатории, потом неделя у сестры. Путевой лист на стойке. Бензин и ремонт — через почту. Зарплата небольшая, по ведомости. Если задержишься — позвони, люди тебя ждут.', {
    title: 'Ключи', image: ART.zinaida, speaker: 'Зинаида Павловна', step: [DOOR_PAGES, DOOR_PAGES],
    options: ['Спасибо, Зинаида Павловна. Не подведу'],
    pick: () => done(),
  });
}

export class Prologue {
  private stage: 'idle' | 'yard' | 'wheel' | 'finished' = 'idle';

  constructor(private hooks: PrologueHooks) {}

  /** A player who missed the train caption gets the introduction here. */
  start(sawTrainOpening = false): void {
    if (this.stage !== 'idle') return;
    this.stage = 'yard';

    const h = this.hooks;
    const setting = sawTrainOpening ? 'Урманлы · Два дня спустя' : TRAIN_OPENING.setting;
    const intro = sawTrainOpening
      ? ''
      : 'Тимуру двадцать, два дня назад он вернулся из армии. В июле собирается поступать в Уфу — впереди два месяца до экзаменов.\n\n';
    const yardLine =
      'Картатай тридцать лет возит почту, но сейчас уезжает по путёвке в санаторий.\nПодменить в отделении некого — до экзаменов на маршрут выйдет внук.';
    const kartatayPage = () => h.page(
      KARTATAY,
      '— До Ключевска поведёшь ты, улым.\nПосмотрим, как вездеход держишь.',
      {
        image: ART.urmanly,
        options: ['За руль'],
        pick: () => this.finish('wheel'),
        skip: () => this.finish('wheel'),
      },
    );
    h.page(setting, intro + yardLine, {
      image: ART.urmanly,
      options: ['Дальше'],
      pick: (i) => {
        if (this.stage !== 'yard' || i !== 0) return;
        this.stage = 'wheel';
        kartatayPage();
      },
      skip: () => this.finish('yard'),
    });
  }

  private finish(from: 'yard' | 'wheel'): void {
    if (this.stage !== from) return;
    this.stage = 'finished';
    this.hooks.finish();
  }
}
