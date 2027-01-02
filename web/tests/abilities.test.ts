import { describe, expect, it } from 'vitest';
import { ABILITIES, allows, isFleetOwner, isOnlyOwner, levelIncludes, memberLevel, storedLevel } from '../src/logic/abilities';
import type { Fleet, Member } from '../src/logic/model';

const person = (id: string, role: Member['role'], extra: Partial<Member> = {}): Member => ({ id, role, displayName: id, seesAllVehicles: true, ...extra });
const fleet = (extra: Partial<Fleet> = {}): Fleet => ({ id: 'f', name: 'Acme', createdBy: 'boss', ...extra });
const count = (m: Member) => ABILITIES.filter((a) => allows(m, a.key)).length;

describe('roles and abilities', () => {
  it('gives each role its usual abilities', () => {
    expect(count(person('a', 'manager'))).toBe(ABILITIES.length);
    expect(count(person('a', 'driver'))).toBe(0);
    expect(count(person('a', 'driver', { kind: 'mechanic' }))).toBe(5);
    expect(levelIncludes('mechanic', 'seeCosts')).toBe(false);
    // A role from a newer version gets no more than a driver.
    expect(storedLevel({ role: 'driver', kind: 'somethingNew' })).toBe('driver');
  });

  it('switches change one ability, and never help a viewer', () => {
    const manager = person('a', 'manager', { can: { seeCosts: false } });
    expect([allows(manager, 'seeCosts'), allows(manager, 'approve')]).toEqual([false, true]);
    expect(allows(person('a', 'driver', { can: { closeProblems: true } }), 'closeProblems')).toBe(true);
    expect(count(person('a', 'driver', { kind: 'viewer', can: { editTrucks: true } }))).toBe(0);
  });

  it('knows who owns the fleet', () => {
    const boss = person('boss', 'manager'), second = person('second', 'manager'), driver = person('dan', 'driver');
    expect(memberLevel(fleet(), boss, [boss, second])).toBe('owner');
    expect(memberLevel(fleet(), second, [boss, second])).toBe('manager');
    // The creator has left and nobody was named: managers stand in.
    expect(isFleetOwner(fleet(), second, [second, driver])).toBe(true);
    expect(isFleetOwner(fleet(), driver, [second, driver])).toBe(false);
    expect(isFleetOwner(fleet(), second, undefined)).toBe(false);
    expect(isFleetOwner(fleet({ ownerUids: ['second'] }), boss, [boss, second])).toBe(false);
    expect([isOnlyOwner('boss', fleet(), [boss, second]), isOnlyOwner('boss', fleet(), [boss])]).toEqual([true, false]);
  });
});
