import * as THREE from 'three';
import { clamp, damp, mulberry32 } from '../core/math';
import type { Ground } from '../world/Ground';
import { buildDevyatka } from '../world/Devyatka';
import { setHighBeam } from '../world/Headlights';
import { Person } from '../world/People';
import type { Collider } from '../world/Props';
import type { Actor } from '../world/Traffic';
import { rollWheels, type VehicleModel } from '../world/Vehicles';
import type { Stop, World } from '../world/World';
import type { Vehicle } from '../vehicle/Vehicle';
import { destTo } from './Career';
import type { Mission } from './Mission';
import { TANK_L } from './Fuel';

/**
 * «Тормозят на дороге» (docs/design.md): once in the service, on a quiet stretch ahead, an
 * dark green «девятка» with tinted glass stands half across the lane. The twins Mars and
 * Snickers hail the van while a cassette thumps.
 *  - Stop, and it is one of three: «поделись бензином» (siphon / haggle / refuse — then the radio is
 *    "confiscated"), «дёрни на буксире» (a fade to black, then «скажи, что от Марса»), «подкинь
 *    пацана» (a nervous lad with a bag, to the next village — he bolts if the GAI waves the van down).
 *  - Drive round them, and they come after the van, flashing and hooting, until a village («Атас!»),
 *    the mud of the river lowland, or until they tire of it;
 *    if the van went over seventy-five doing it, the sergeant hears about it and fines Timur himself.
 * No weapons in sight, no fight: the danger is in the voice and the joke is the decade's.
 */
export interface RoadStopState { done: boolean; day?: number; outcome?: 'gave' | 'haggled' | 'robbed' | 'towed' | 'refused' | 'rode' | 'fled'; friend?: boolean }

export interface RoadStopHooks {
  choice(speaker: string, line: string, options: string[], pick: (i: number) => void): void;
  closeChoice(): void;
  choiceOpen(): boolean;
  /** Someone else already rides in the cab's one passenger seat (another story's rider). */
  seatTaken?(): boolean;
  say(speaker: string, line: string): void;
  hint(id: string, text: string, keys?: string): void;
  toast(text: string): void;
  blackout(title: string, text: string, seconds: number, mid: () => void, done: () => void, stamp: string): void;
  boom(level: number): void;
  shout(level: number): void;
  /** Their horn, behind the van. */
  horn(level: number): void;
  fine(amount: number, note: string): void;
  /** The radio taken off the dashboard for the day. */
  takeRadio(): void;
  /** The GAI has the van stopped (the lad bolts). */
  police(): boolean;
}

const TWIN_NAMES = { mars: 'Марс', snickers: 'Сникерс' };
type Twin = keyof typeof TWIN_NAMES;
const KID = 'Пацан с сумкой';
type Kind = 'fuel' | 'tow' | 'kid';

export class RoadStop {
  private s0 = 0;
  private state: 'off' | 'wait' | 'talk' | 'parked' | 'ride' | 'chase' | 'leave' | 'over' = 'off';
  private model: VehicleModel | null = null;
  private col: Collider | null = null;
  private actor: Actor | null = null;
  private twins: Record<Twin, Person> | null = null;
  private kind: Kind = 'fuel';
  private still = 0;
  private hinted = false;
  private sCar = 0;
  private vCar = 0;
  private latCar = 1.1;
  private hornT = 2;
  private shoutT = 1;
  private chaseT = 0;
  private offRoadT = 0;
  private maxKmh = 0;
  private dest: Stop | null = null;
  private chatT = 6;
  private chatI = 0;
  private radioTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly s: RoadStopState;

  constructor(private world: World, private ground: Ground, private mission: Mission, private hooks: RoadStopHooks, private day: number, saved: RoadStopState | undefined, blocked: boolean) {
    this.s = saved ? { ...saved } : { done: false };
    if (this.s.day === day && this.s.outcome === 'robbed') this.hooks.takeRadio();
    if (this.s.done || blocked || day < 5) return;
    const r = mulberry32(day * 977 + 31);
    if (r() > 0.35) return;
    const m = ground.marks, maxS = Math.max(0, ...mission.stops.map((st) => st.s));
    const rail = m.town + 520;
    // quiet stretches: past the level crossing on the asphalt, the forest track after the fork, the woods past Sosnovka
    const spots = [rail + 110, m.junction + 260, m.sosEnd + 180]
      .filter((s) => s < maxS - 150 && mission.stops.every((st) => Math.abs(st.s - s) > 160));
    if (!spots.length) return;
    this.s0 = spots[Math.floor(r() * spots.length)];
    this.kind = (['fuel', 'tow', 'kid'] as Kind[])[Math.floor(r() * 3)];
    this.build();
    this.state = 'wait';
  }

  /** What to keep at the end of the day. */
  get saved(): RoadStopState { return { ...this.s }; }

  /** The lad is in the cab: the day isn't over until he is out. */
  get riding(): boolean { return this.state === 'ride'; }

  private build(): void {
    const g = this.ground, f = g.main.frame(this.s0);
    // half across the right lane, nose toward the middle of the road
    const m = buildDevyatka();
    const x = f.x + f.rx * this.latCar, z = f.z + f.rz * this.latCar;
    const yaw = Math.atan2(f.tx, f.tz) + 0.85;
    m.group.position.set(x, g.height(x, z), z);
    m.group.rotation.y = yaw;
    this.world.group.add(m.group);
    this.model = m;
    this.col = { x, z, r: Math.hypot(m.width, m.length) / 2, hw: m.width / 2, hd: m.length / 2, rot: yaw, box: true };
    this.world.colliders.dynamic.push(this.col);
    this.actor = { x, z, vx: 0, vz: 0, yaw, hw: m.width / 2, hl: m.length / 2 };
    this.world.traffic.actors.push(this.actor);
    // Mars hails from the lane, Snickers stands clear of the car on the shoulder.
    const mars = new Person('mars', {}), snickers = new Person('snickers', {});
    this.twins = { mars, snickers };
    mars.waveClip = true;
    const place = (p: Person, along: number, lat: number, yaw: number) => {
      const px = f.x + f.tx * along + f.rx * lat, pz = f.z + f.tz * along + f.rz * lat;
      p.group.position.set(px, g.height(px, pz), pz);
      p.group.rotation.y = yaw;
      this.world.group.add(p.group);
      this.world.people.push(p);
    };
    const back = Math.atan2(-f.tx, -f.tz);
    place(mars, -5.2, -0.45, back);
    place(snickers, -1.8, -3.25, back - 0.2);
  }

  private removeTwins(): void {
    if (!this.twins) return;
    for (const p of Object.values(this.twins)) {
      p.group.removeFromParent();
      const i = this.world.people.indexOf(p);
      if (i >= 0) this.world.people.splice(i, 1);
    }
    this.twins = null;
  }

  dispose(): void {
    clearTimeout(this.radioTimer);
    this.removeTwins();
    this.hooks.boom(0);
    if (this.model) this.model.group.removeFromParent();
    if (this.col) { const i = this.world.colliders.dynamic.indexOf(this.col); if (i >= 0) this.world.colliders.dynamic.splice(i, 1); }
    if (this.actor) { const i = this.world.traffic.actors.indexOf(this.actor); if (i >= 0) this.world.traffic.actors.splice(i, 1); }
    this.model = null; this.col = null; this.actor = null;
    this.state = 'over';
  }

  private get carPos(): THREE.Vector3 { return this.model ? this.model.group.position : new THREE.Vector3(1e9, 0, 1e9); }

  update(dt: number, v: Vehicle): void {
    if (this.state === 'off' || this.state === 'over') return;
    const h = this.hooks;
    const p = this.carPos;
    const d = Math.hypot(p.x - v.x, p.z - v.z);
    const kmh = Math.abs(v.speedKmh);
    const music = this.state === 'wait' || this.state === 'talk' || this.state === 'chase' || this.state === 'parked';
    h.boom(music ? clamp(1 - d / 240, 0, 1) ** 1.5 * (this.state === 'chase' ? 1.2 : 1) : 0);
    if (this.state === 'ride') {
      if (d > 220) this.removeTwins();
      this.ride(dt, v, kmh);
      return;
    }
    if (this.state === 'chase') { this.chase(dt, v, kmh); return; }
    if (this.state === 'leave') { this.leave(dt, v); return; }
    if (this.state === 'parked') { if (d > 220) this.dispose(); return; }
    if (this.twins && d < 120) {
      const { mars, snickers } = this.twins;
      const hailing = this.state === 'wait' && d > 24;
      mars.wave = hailing ? 0.6 : 0;
      snickers.wave = hailing && d < 60 ? 0.6 : 0;
      if (d < 30) for (const twin of [mars, snickers]) {
        const p = twin.group.position;
        const yaw = Math.atan2(v.x - p.x, v.z - p.z);
        const error = yaw - twin.group.rotation.y;
        twin.group.rotation.y += damp(0, Math.atan2(Math.sin(error), Math.cos(error)), 5, dt);
      }
    }
    if (!this.hinted && d < 170) {
      this.hinted = true;
      h.hint('roadstop', 'Впереди поперёк полосы стоит тёмно-зелёная «девятка». Кассета бухает на всю округу, двое у машины машут: тормози.');
    }
    if (this.state === 'talk') {
      if (d > 35) {
        h.closeChoice();
        this.twins?.mars.stopGesture();
        this.still = 0;
        this.state = 'wait';
      }
      return;
    }
    this.still = d < 22 && kmh < 2 ? this.still + dt : 0;
    if (this.still > 0.8 && !h.choiceOpen()) { this.state = 'talk'; this.talk(v); return; }
    // gone round them: they come after the van
    const sv = this.ground.main.nearestS(v.x, v.z);
    if (sv > this.s0 + 12 && d < 60) this.startChase();
  }

  // ------------------------------------------------------------ stopping for them

  private speak(twin: Twin, line: string, gesture: 'Gesture' | 'Point' | 'Angry'): void {
    this.twins?.[twin === 'mars' ? 'snickers' : 'mars'].stopGesture();
    this.twins?.[twin].gesture(gesture, 'Point', 'Talking');
    this.hooks.say(TWIN_NAMES[twin], line);
  }

  private talk(v: Vehicle): void {
    const h = this.hooks;
    const after = () => { this.s.done = true; this.s.day = this.day; this.state = 'parked'; };
    const ask = (line: string, options: string[], pick: (i: number) => void) => {
      if (this.twins) {
        this.twins.mars.wave = 0;
        this.twins.snickers.wave = 0;
        this.twins.mars.gesture(this.kind === 'kid' ? 'Point' : 'Gesture', 'Talking');
      }
      h.choice(TWIN_NAMES.mars, line, options, pick);
    };
    if (this.kind === 'kid' && h.seatTaken?.()) this.kind = 'fuel';
    if (this.kind === 'kid') {
      const ahead = this.mission.stops.filter((st) => !st.done && st.s > this.s0 + 100 && !st.branch);
      this.dest = ahead[0] ?? null;
      if (!this.dest) this.kind = 'fuel';
    }
    if (this.kind === 'fuel') {
      // Keep at least two litres for the mail; don't offer fuel the player doesn't have.
      const amounts = [5, 2].filter(litres => v.fuel * TANK_L >= litres + 2);
      const options: string[] = amounts.map(litres => litres === 5 ? 'Слить им 5 литров из бака' : 'Только 2 литра — мне ещё почту везти');
      const low = amounts.length === 0;
      options.push(low ? 'У самого на донышке. Посмотри на прибор' : 'Бензин почтовый. Не дам');
      ask('Здорово, Печкин. Обсохли мы. Слей пяток литров, а? Канистра и шланг есть.', options, (i) => {
        const litres = amounts[i];
        if (litres !== undefined) {
          v.fuel = Math.max(0, v.fuel - litres / TANK_L);
          this.mission.extra(`Близнецы · поделился бензином, ${litres} л`, 0, 0);
          this.mission.addTime(120);
          this.s.outcome = litres === 5 ? 'gave' : 'haggled'; this.s.friend = litres === 5;
          if (litres === 5) this.speak('mars', 'Красава. Если что — скажешь, от Марса. Сникерс, давай канистру.', 'Point');
          else this.speak('snickers', 'Два так два. До заправки дотянем. Езжай, почтальон.', 'Point');
          h.toast(`Слили ${litres} л · задержались на 2 минуты`);
        } else if (low) {
          this.s.outcome = 'refused';
          this.speak('snickers', 'Да вижу, вижу. Сам скоро встанешь. Марс, другую тормози. Езжай, дембель.', 'Point');
        } else {
          this.s.outcome = 'robbed';
          this.speak('mars', 'Почтовый? А магнитола тоже почтовая? Сымай, Сникерс. Конфискуем — за моральный ущерб. Езжай, почтальон, не задерживай.', 'Point');
          this.twins?.snickers.gesture('Angry', 'Point', 'Talking');
          this.radioTimer = setTimeout(() => { h.takeRadio(); h.toast('Магнитолу сняли · радио молчит до конца дня'); }, 1800);
        }
        after();
      });
    } else if (this.kind === 'tow') {
      ask('Э, почтальон! Дёрни на буксире, а? Аккумулятор сел, а девятка с толкача не заводится. Трос есть.', ['Давай трос', 'Некогда, мужики'], (i) => {
        if (i === 0) {
          this.mission.addTime(300);
          this.mission.extra('Близнецы · помог завести «девятку»', 0, 0);
          this.twins?.mars.stopGesture();
          h.blackout('Буксир', 'Сникерс цепляет трос за фаркоп. Рывок, ещё рывок. «Девятка» чихнула, выплюнула сизое облако и завелась. Марс хлопает вездеход по крыше.', 2.6, () => {},
            () => this.speak('mars', 'Спасибо, дембель. Выручил. Скажешь, что от Марса, — нигде не тронут.', 'Gesture'), 'Завелась');
          this.s.outcome = 'towed'; this.s.friend = true;
        } else {
          this.s.outcome = 'refused';
          this.speak('snickers', 'Некогда ему… Ну смотри, Печкин. Дорога длинная, а район маленький.', 'Angry');
        }
        after();
      });
    } else {
      const to = destTo(this.dest!.id, 'gen');
      ask(`Слышь, почтальон, подкинь пацана с сумкой ${to}. Ему срочно, а у нас тут дела. Сумку не трогай — там личное.`, ['Садись', 'Не положено, мужики'], (i) => {
        if (i === 0) {
          this.s.outcome = 'rode';
          this.s.done = true; this.s.day = this.day;
          this.state = 'ride';
          this.twins?.mars.stopGesture();
          this.chatT = 5; this.chatI = 0;
          h.toast(`${KID} садится в кабину · ${to}`);
        } else {
          this.s.outcome = 'refused';
          this.speak('snickers', 'Не положено… Законник нашёлся. Ну-ну.', 'Angry');
          after();
        }
      });
    }
  }

  private ride(dt: number, v: Vehicle, kmh: number): void {
    const h = this.hooks, dest = this.dest!;
    // the GAI waves the van down: he is out of the door and into the bushes
    if (h.police()) {
      h.say(KID, 'Тормози, я тут выйду! Всё, дядя, ты меня не видел!');
      h.toast('Пацан выскочил и ушёл в кусты — с сумкой');
      this.state = 'parked';
      return;
    }
    const d = Math.hypot(dest.pos.x - v.x, dest.pos.z - v.z);
    if (d < 32 && kmh < 2.5) {
      h.say(KID, 'Всё, приехали. Спасибо, дядя. Марсу скажу, что довёз. И это… ты меня не видел.');
      this.mission.extra(`Попутчик · пацан от Марса ${destTo(dest.id, 'gen')}`, 0, 0);
      this.state = 'parked';
      return;
    }
    if (kmh > 8) this.chatT -= dt;
    const lines = [
      'А ты быстро можешь? Не, не надо быстро. Нормально едь. Обычно.',
      'Это… если менты — я с тобой не ехал. Я вообще по грибы.',
      'Что в сумке? Ничего в сумке. Носки. Тёплые.',
      'Музыку сделай погромче. Не, потише. Как было.',
    ];
    if (this.chatT <= 0 && this.chatI < lines.length && !h.choiceOpen()) { h.say(KID, lines[this.chatI++]); this.chatT = 22 + Math.random() * 12; }
  }

  // ------------------------------------------------------------ driving round them

  private startChase(): void {
    this.state = 'chase';
    this.s.done = true; this.s.day = this.day; this.s.outcome = 'fled';
    this.removeTwins();
    this.sCar = this.s0;
    this.vCar = 4;
    this.chaseT = 0;
    this.maxKmh = 0;
    setHighBeam(this.model?.lights, 1);
    this.hooks.hint('roadstop-chase', 'Близнецы запрыгнули в «девятку» и с визгом пошли следом. Мигают фарами, гудят. Оторвись до деревни или поста — при людях они не полезут.');
  }

  private chase(dt: number, v: Vehicle, kmh: number): void {
    const h = this.hooks, g = this.ground, m = g.marks;
    this.chaseT += dt;
    this.maxKmh = Math.max(this.maxKmh, kmh);
    const onMain = g.nearestRoad(v.x, v.z, 14)?.sample.road === g.main;
    this.offRoadT = onMain ? 0 : this.offRoadT + dt;
    const sv = g.main.nearestS(v.x, v.z);
    // keep a car-length or three behind the van; never into it
    const gap = sv - this.sCar;
    const surf = g.main.zoneAt(this.sCar).surface;
    const vmax = surf === 'asphalt' ? 30 : surf === 'mud' ? 4 : 17;
    const want = clamp((gap - 12) * 1.3 + Math.abs(v.vx), 0, vmax);
    this.vCar += clamp(want - this.vCar, -9 * dt, 5 * dt);
    this.sCar += Math.min(this.vCar * dt, Math.max(0, gap - 7));
    this.place(0.4, 0, dt);
    this.hornT -= dt;
    if (this.hornT <= 0 && gap < 80) { this.hornT = 2.5 + Math.random() * 3; h.horn(clamp(1 - gap / 80, 0.3, 1)); }
    this.shoutT -= dt;
    if (this.shoutT <= 0 && gap < 50) { this.shoutT = 3 + Math.random() * 4; h.shout(clamp(1 - gap / 50, 0.3, 1)); }
    setHighBeam(this.model?.lights, Math.floor(this.chaseT * 3) % 2 === 0 ? 1 : 0);
    // where it ends: people about, the lowland's mud, the van off the main road, or they tire of it
    const village = this.world.hamlets.some(([a]) => sv > a - 30 && sv < a + 60) || (sv > m.sosStart - 30 && sv < m.sosStart + 60) || Math.abs(sv - this.world.gai.sPost) < 160;
    if (village) return this.stopChase('Атас!.. «Девятка» тормозит, разворачивается через обочину и уходит назад. Сквозь музыку слышно: «Марс, менты!»');
    if (this.sCar > m.mud - 15) return this.stopChase('«Девятка» забуксовала в низине. Сзади — вой мотора, мат и брызги грязи. Вездеход с передним мостом идёт дальше.');
    if (this.offRoadT > 6) return this.stopChase('Свернул с большака — «девятка» постояла на перекрёстке, побибикала и уехала.');
    if (this.chaseT > 110) return this.stopChase('Близнецам надоело. «Девятка» отстала.');
  }

  private stopChase(text: string): void {
    const h = this.hooks;
    h.hint('roadstop-end', text);
    this.state = 'leave';
    setHighBeam(this.model?.lights, 0);
    // racing about the district: the sergeant hears of it from someone
    if (this.maxKmh > 75) {
      const top = Math.round(this.maxKmh / 5) * 5;
      setTimeout(() => {
        h.say('Сержант Кузьмин, ГАИ (по рации в сельсовете)', `Почта, ты чего по району под ${top} гоняешь? Мне уже из двух деревень звонили. Заедешь на пост — оформим протокол.`);
        h.fine(40000, 'превышение скорости');
      }, 6000);
    }
  }

  private leave(dt: number, v: Vehicle): void {
    // back the way they came, and gone once out of sight
    this.vCar = Math.min(this.vCar + dt * 4, 14);
    this.sCar = Math.max(5, this.sCar - this.vCar * dt);
    this.place(-1.6, Math.PI, dt);
    const p = this.carPos;
    if (Math.hypot(p.x - v.x, p.z - v.z) > 260) this.dispose();
  }

  /** Follow the road while easing into the lane and turning with the car's collider. */
  private place(lat: number, turn: number, dt: number): void {
    const m = this.model;
    if (!m) return;
    const f = this.ground.main.frame(this.sCar);
    this.latCar = damp(this.latCar, lat, 4, dt);
    const x = f.x + f.rx * this.latCar, z = f.z + f.rz * this.latCar;
    const dx = x - m.group.position.x, dz = z - m.group.position.z;
    m.group.position.set(x, this.ground.height(x, z), z);
    const yaw = Math.atan2(f.tx, f.tz) + turn;
    const error = yaw - m.group.rotation.y;
    m.group.rotation.y += damp(0, Math.atan2(Math.sin(error), Math.cos(error)), 12, dt);
    rollWheels(m, Math.hypot(dx, dz));
    const vx = dt > 0 ? dx / dt : 0, vz = dt > 0 ? dz / dt : 0;
    if (this.col) { this.col.x = x; this.col.z = z; this.col.rot = m.group.rotation.y; this.col.vx = vx; this.col.vz = vz; }
    if (this.actor) { this.actor.x = x; this.actor.z = z; this.actor.yaw = m.group.rotation.y; this.actor.vx = vx; this.actor.vz = vz; }
  }
}
