import type { ComponentType } from 'react';
import type { IconProps, IconWeight } from '@phosphor-icons/react';
import {
  Archive, ArrowCounterClockwise, ArrowDown, ArrowSquareOut, ArrowsClockwise, ArrowsLeftRight, ArrowUp, ArrowUUpLeft, Bell,
  CalendarBlank, CalendarCheck, CalendarPlus, CalendarX, Camera, Car, CaretDown, CaretLeft, CaretRight, CaretUp, ChatCircleDots, Check,
  CheckCircle, Circle, CircleDashed, ClipboardText, Clock, ClockCounterClockwise, Compass, EnvelopeSimple, Flag, FloppyDisk, Gauge, GearSix,
  Hammer, Hand, Hourglass, Key, Lasso, LinkSimple, ListBullets, ListChecks, MagnifyingGlass, MapTrifold, MinusCircle, Package,
  PencilSimple, Phone, Plus, Printer, Question, SealCheck, SealWarning, Smiley, ThumbsUp, Trash, WarningCircle, Warning, WarningOctagon, WifiSlash,
  Wrench, X, XCircle,
} from '@phosphor-icons/react';

// The website's icons: Phosphor (MIT), picked to match the iPhone app's symbols one for one.
// Apple's own symbols may only be used in apps, not on websites. `fill` ones are solid in the app too.
const ICONS = {
  add: [Plus, 'bold'],
  alert: [WarningCircle, 'regular'],
  archive: [Archive, 'regular'],
  back: [CaretLeft, 'bold'],
  bell: [Bell, 'regular'],
  calendar: [CalendarBlank, 'regular'],
  calendarAdd: [CalendarPlus, 'regular'],
  calendarDone: [CalendarCheck, 'regular'],
  calendarOverdue: [CalendarX, 'fill'],
  camera: [Camera, 'regular'],
  car: [Car, 'regular'],
  carFill: [Car, 'fill'],
  chainsaw: [Hammer, 'fill'],
  check: [Check, 'bold'],
  checked: [CheckCircle, 'fill'],
  checklist: [ListChecks, 'bold'],
  clipboard: [ClipboardText, 'regular'],
  clock: [Clock, 'regular'],
  close: [X, 'bold'],
  disclose: [CaretRight, 'bold'],
  down: [ArrowDown, 'bold'],
  edit: [PencilSimple, 'regular'],
  email: [EnvelopeSimple, 'regular'],
  failed: [XCircle, 'fill'],
  flag: [Flag, 'regular'],
  gauge: [Gauge, 'regular'],
  hammer: [Hammer, 'regular'],
  hand: [Hand, 'regular'],
  help: [Question, 'regular'],
  history: [ClockCounterClockwise, 'regular'],
  hourglass: [Hourglass, 'regular'],
  key: [Key, 'regular'],
  less: [CaretUp, 'bold'],
  link: [LinkSimple, 'regular'],
  list: [ListBullets, 'regular'],
  map: [MapTrifold, 'regular'],
  more: [CaretDown, 'bold'],
  move: [ArrowsLeftRight, 'regular'],
  notChecked: [CircleDashed, 'regular'],
  notDefect: [SealWarning, 'regular'],
  offline: [WifiSlash, 'regular'],
  ok: [CheckCircle, 'regular'],
  open: [ArrowSquareOut, 'regular'],
  package: [Package, 'regular'],
  phone: [Phone, 'regular'],
  print: [Printer, 'regular'],
  problem: [ChatCircleDots, 'regular'],
  remove: [MinusCircle, 'fill'],
  repaired: [SealCheck, 'fill'],
  restore: [ArrowCounterClockwise, 'regular'],
  rope: [Lasso, 'regular'],
  save: [FloppyDisk, 'regular'],
  search: [MagnifyingGlass, 'regular'],
  settings: [GearSix, 'regular'],
  smile: [Smiley, 'regular'],
  sync: [ArrowsClockwise, 'regular'],
  thumbsUp: [ThumbsUp, 'regular'],
  trash: [Trash, 'regular'],
  undo: [ArrowUUpLeft, 'regular'],
  unselected: [Circle, 'regular'],
  unsafe: [WarningOctagon, 'fill'],
  up: [ArrowUp, 'bold'],
  warning: [Warning, 'fill'],
  website: [Compass, 'regular'],
  wrench: [Wrench, 'regular'],
  wrenchFill: [Wrench, 'fill'],
} as const satisfies Record<string, readonly [ComponentType<IconProps>, IconWeight]>;

export type IconName = keyof typeof ICONS;

/** Decorative: the words beside it (or the button's aria-label) say what it means. Sized to the text around it unless `size` is given. */
export function Icon({ name, size = '1.2em', className = '' }: { name: IconName; size?: number | string; className?: string }) {
  const [Symbol, weight] = ICONS[name];
  return <Symbol aria-hidden className={`ico ${className}`} size={size} weight={weight} />;
}
