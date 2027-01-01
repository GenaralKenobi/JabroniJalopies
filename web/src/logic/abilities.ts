import type { Fleet, Member, Role } from './model';

// Who can do what, matching VehicleMaintenance/Models/Abilities.swift. The server enforces all of
// this (firebase/firestore.rules); the website only hides what won't work.

export const ACCESS_LEVELS = ['owner', 'manager', 'mechanic', 'driver', 'viewer'] as const;
export type AccessLevel = typeof ACCESS_LEVELS[number];
export const levelName = (level: AccessLevel) => level[0].toUpperCase() + level.slice(1);

export const levelSummary: Record<AccessLevel, string> = {
  owner: 'Can do everything. Only owners can change roles, remove managers, delete records for good, and manage the Dropbox copy.',
  manager: 'Runs the fleet day to day: trucks, checklists, reminders, approvals, costs and inviting drivers.',
  mechanic: "Closes problems, logs services without approval, and looks after specs, reminders, saws, ropes and chains. Usually doesn't see costs.",
  driver: 'Does checklists, reports problems, updates mileage, and logs services that wait for approval.',
  viewer: "Can look at everything a driver sees, but can't change anything.",
};

/** Names are stored in the member's `can` map, so don't rename them. The note is for names that could mislead. */
export const ABILITIES = [
  { key: 'closeProblems', title: 'Close Problems', note: 'Also priorities and "being worked on".' },
  { key: 'logServices', title: 'Log Services Without Approval' },
  { key: 'approve', title: 'Approve Services and Receipts', note: 'Receipts show prices, so they need See Costs too.' },
  { key: 'seeCosts', title: 'See Costs' },
  { key: 'editTrucks', title: 'Edit Trucks and Specs', note: 'Only managers can add or delete trucks.' },
  { key: 'editReminders', title: 'Edit Reminders' },
  { key: 'editChecklists', title: 'Edit Checklists' },
  { key: 'editContents', title: "Edit What's on Every Truck" },
  { key: 'editEquipment', title: 'Manage Saws, Ropes and Chains', note: 'Includes approving rope length changes.' },
  { key: 'invite', title: 'Invite People', note: 'Drivers and viewers only.' },
] as const;
export type Ability = typeof ABILITIES[number]['key'];

const MECHANIC: Ability[] = ['closeProblems', 'logServices', 'editTrucks', 'editReminders', 'editEquipment'];

/** The abilities that come with it, before any switches. */
export const levelIncludes = (level: AccessLevel, ability: Ability) =>
  level === 'owner' || level === 'manager' || (level === 'mechanic' && MECHANIC.includes(ability));

/** Owners always have every ability, and viewers never have any. */
export const hasSwitches = (level: AccessLevel) => level !== 'owner' && level !== 'viewer';

/** Stored as `role` (all that older app versions understand) plus `kind` for the two they don't know. */
export const levelRole = (level: AccessLevel): Role => (level === 'owner' || level === 'manager' ? 'manager' : 'driver');
export const levelKind = (level: AccessLevel): string | undefined => (level === 'mechanic' || level === 'viewer' ? level : undefined);

/** Without knowing whether they're an owner, which is on the fleet: see `memberLevel`. */
export function storedLevel({ role, kind }: { role: Role; kind?: string }): AccessLevel {
  if (role === 'manager') return 'manager';
  return kind === 'mechanic' || kind === 'viewer' ? kind : 'driver';
}

export function allows(member: Member, ability: Ability): boolean {
  const level = storedLevel(member);
  return level !== 'viewer' && (member.can?.[ability] ?? levelIncludes(level, ability));
}

/** The people named as owners, or whoever created the fleet if nobody has been. */
export const fleetOwners = (fleet: Fleet) => fleet.ownerUids ?? [fleet.createdBy];

/** If the creator has left and nobody was named, every manager counts as an owner. */
export function isFleetOwner(fleet: Fleet | undefined, member: Member, members: Member[] | undefined): boolean {
  if (!fleet || member.role !== 'manager') return false;
  if (fleetOwners(fleet).includes(member.id)) return true;
  return !fleet.ownerUids && !!members?.length && !members.some((m) => m.id === fleet.createdBy);
}

export const memberLevel = (fleet: Fleet | undefined, member: Member, members: Member[] | undefined): AccessLevel =>
  (isFleetOwner(fleet, member, members) ? 'owner' : storedLevel(member));

/** True if this person leaving would leave others in a fleet nobody owns. */
export function isOnlyOwner(uid: string, fleet: Fleet, members: Member[]): boolean {
  const owners = members.filter((m) => isFleetOwner(fleet, m, members));
  return members.length > 1 && owners.length === 1 && owners[0].id === uid;
}
