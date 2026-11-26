import type { Ground } from '../world/Ground';
import type { World } from '../world/World';
import type { Person } from '../world/People';
import type { Vehicle } from '../vehicle/Vehicle';
import { makeAlia } from '../world/Alia';
import { TOWN, townPlace } from '../world/TownLayout';
import { ALIA, aliaScene, aliaShift, completeAlia, readAlia, type AliaShift, type AliaState } from './AliaStory';

export interface AliaHooks {
  choice(who: string, text: string, options: string[], pick: (i: number) => void): void;
  closeChoice(): void;
  choiceOpen(): boolean;
  say(who: string, text: string): void;
  hint(text: string): void;
  clearHint(): void;
  seat(on: boolean): void;
  complete(state: AliaState): void;
}
/** Physical locations shared by the encounter and tests; no new road or interior. */
export function aliaPlaces(world: World, ground: Ground) {
  const home = world.villageHomes.find(h => h.id === 'alia');
  if (!home) throw new Error('Alia needs her Urmanly plot');
  const roadPoint = (road: Ground['main'], s: number, side: number) => {
    const f = road.frame(s), lat = side * (road.zoneAt(s).width / 2 + 2.5);
    return {x:f.x+f.rx*lat,z:f.z+f.rz*lat,rot:Math.atan2(-f.rx*side,-f.rz*side)};
  };
  const { aliaS, aliaLat } = TOWN.bus;
  return {home:roadPoint(ground.homeRoad,home.s,home.side),town:townPlace(ground.main,aliaS,aliaLat),post:world.postDoor};
}

const FAREWELL_SECONDS = 6;
const REPLY_SECONDS = 2;
const WALK_SPEED = 1.1;

/** One optional commute. No mission time, reward, penalty or main-route passenger. */
export class AliaRide {
  private state: 'wait'|'asked'|'ride'|'arrival'|'leaving'|'done' = 'wait';
  private person: Person | null = null;
  private wait = 0;
  private still = 0;
  private chat = 10;
  private said = false;
  private hinted = false;
  private hailed = false;
  private leave = 0;
  private walkStopAt = FAREWELL_SECONDS;
  private exitHeading = 0;
  private readonly before: AliaState;
  private readonly scene;
  private readonly places;

  constructor(private world: World, private ground: Ground, private day: number, private shift: AliaShift,
    state: AliaState | undefined, private hooks: AliaHooks, createPerson = makeAlia) {
    this.before = readAlia(state);
    this.scene = aliaScene(this.before,shift);
    this.places = aliaPlaces(world,ground);
    if (aliaShift(day,this.before) !== shift) { this.state='done'; return; }
    const p = this.person = createPerson();
    const at = shift === 'morning' ? this.places.home : this.places.town;
    p.group.position.set(at.x,ground.height(at.x,at.z),at.z); p.group.rotation.y=at.rot;
    world.group.add(p.group); world.people.push(p);
  }
  get riding(): boolean { return this.state==='ride'||this.state==='arrival'||this.state==='leaving'; }
  get busy(): boolean { return this.state==='asked'||this.state==='arrival'||this.state==='leaving'; }
  get active(): boolean { return this.state!=='done'; }
  private removePerson(): void {
    if (!this.person) return;
    this.person.group.removeFromParent();
    const i=this.world.people.indexOf(this.person);if(i>=0)this.world.people.splice(i,1);
    this.person=null;
  }
  dispose(): void {
    if (this.state === 'asked' || this.state === 'arrival') this.hooks.closeChoice();
    this.removePerson();
    this.hooks.seat(false);
    this.hooks.clearHint();
    this.state = 'done';
  }

  private faceVan(v: Vehicle): void {
    const group = this.person?.group;
    if (!group) return;
    const dx = v.x - group.position.x, dz = v.z - group.position.z;
    if (Math.hypot(dx, dz) > 0.1) group.rotation.y = Math.atan2(dx, dz);
  }

  private startFarewell(to: { x: number; z: number }, v: Vehicle): void {
    this.state = 'leaving';
    const p = this.person;
    if (!p) return;
    let { x, z } = to;
    if (this.shift === 'morning') {
      // Walk toward the square on the sidewalk beside the post office steps.
      const { tx, tz, rx, rz } = this.ground.main.frame(TOWN.post.s);
      x += 1.8 * tx + 2.3 * rx;
      z += 1.8 * tz + 2.3 * rz;
      this.exitHeading = Math.atan2(tx, tz);
    } else {
      this.exitHeading = this.places.home.rot + Math.PI;
    }
    p.group.position.set(x, this.ground.height(x, z), z);
    this.faceVan(v);
    p.human.play('Talking', { fade: 0, restart: true });
    p.group.visible = true;
    this.walkStopAt = FAREWELL_SECONDS - Math.min(p.human.duration('WalkStop'), 2);
  }

  private updateFarewell(dt: number): void {
    const before = this.leave;
    this.leave += dt;
    if (this.leave >= FAREWELL_SECONDS) { this.dispose(); return; }
    const p = this.person;
    if (!p || this.leave < REPLY_SECONDS) return;
    const walking = Math.min(this.leave, this.walkStopAt) - Math.max(before, REPLY_SECONDS);
    if (walking > 0) {
      p.group.rotation.y = this.exitHeading;
      const { x, z } = p.group.position;
      const nx = x + Math.sin(this.exitHeading) * WALK_SPEED * walking;
      const nz = z + Math.cos(this.exitHeading) * WALK_SPEED * walking;
      p.group.position.set(nx, this.ground.height(nx, nz), nz);
    }
    p.human.play(this.leave < this.walkStopAt ? 'Walk' : 'WalkStop', { once: this.leave >= this.walkStopAt });
  }

  update(dt: number, v: Vehicle): void {
    if(this.state==='done')return;
    const h=this.hooks, speed=Math.abs(v.speedKmh);
    if(this.state==='leaving') {
      this.updateFarewell(dt);
      return;
    }
    const from=this.shift==='morning'?this.places.home:this.places.town;
    const d=Math.hypot(v.x-from.x,v.z-from.z);
    const p = this.person;
    if(this.state==='asked') {
      if(d>30||speed>10){
        h.closeChoice();this.state='wait';this.still=0;
        p?.human.play('Idle');
      } else if (p?.human.clipFinished) p.human.play('Idle');
      return;
    }
    if(h.choiceOpen())return;
    if(this.state==='wait') {
      this.wait+=dt;
      if(this.wait>240){this.dispose();return;}
      if(d<80&&!this.hinted){this.hinted=true;h.hint(this.shift==='morning'?'Алия у голубых ворот · можно подвезти до Ключевска':'Алия у остановки · можно подвезти в Урманлы');}
      if (d >= 55) this.hailed = false;
      if (p?.human.clipFinished) p.human.play('Idle');
      if (d < 55 && d > 15 && !this.hailed) {
        this.hailed = true;
        this.faceVan(v);
        p?.human.play('HandRaise', { once: true, restart: true });
      }
      this.still=d<18&&speed<2&&v.handbrake?this.still+dt:0;
      if(this.still<.6)return;
      this.state='asked';
      this.faceVan(v);
      p?.human.play('Talking', { once: true });
      h.choice(ALIA,this.scene.pickup,['Садись, подвезу','Сегодня не смогу, извини'],i=>{
        if(this.state!=='asked')return;
        if(i!==0){h.say(ALIA,'Ничего, я на автобусе. До встречи.');this.dispose();return;}
        this.state='ride';this.still=0;if(this.person)this.person.group.visible=false;
        h.seat(true);h.hint(this.shift==='morning'?'Алия в кабине · остановитесь у почты':'Алия в кабине · до голубых ворот в Урманлы');
      });
      return;
    }
    if(this.state!=='ride')return;
    if(speed>5)this.chat-=dt;
    if(this.chat<=0&&!this.said){this.said=true;h.say(ALIA,this.scene.chatter);}
    const to=this.shift==='morning'?this.places.post:this.places.home;
    const arrivalRadius = this.shift === 'morning' ? TOWN.post.arrivalRadius : 20;
    this.still=Math.hypot(v.x-to.x,v.z-to.z)<arrivalRadius&&speed<2&&v.handbrake?this.still+dt:0;
    if(this.still<.6)return;
    this.state='arrival';
    // Even a very short/fast trip keeps its biographical beat at the stop.
    const text=(this.said?'':this.scene.chatter+'\n\n')+this.scene.arrival;
    h.choice(ALIA,text,this.scene.answers.map(a=>a.text),i=>{
      if(this.state!=='arrival'||!this.scene.answers[i])return;
      h.complete(completeAlia(this.before,this.day,this.shift,i));
      h.seat(false);
      this.startFarewell(to, v);
      h.say(ALIA,this.scene.answers[i].reply);
    });
  }
}
