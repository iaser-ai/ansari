// Failure-answer pins (spec 479, phase 1): the list names every route file,
// so a route added later is either listed with its answers or fails here.
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ANSWERS, PLACE_OF, ROUTE_FILES } from './answers';
import { PLACES } from '@/lib/report/places';

const API_DIR = path.resolve(__dirname, '../../src/app/api');

function routeDirectories(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routeDirectories(full);
    return name === 'route.ts' ? [path.relative(API_DIR, dir).split(path.sep).join('/')] : [];
  });
}

describe('failure answers: inventory', () => {
  const onDisk = routeDirectories(API_DIR).sort();

  it('finds the route files it is meant to read', () => {
    expect(onDisk.length).toBeGreaterThanOrEqual(24);
  });

  it('lists every route file, and none that is gone', () => {
    expect(Object.keys(ROUTE_FILES).sort()).toEqual(onDisk);
  });

  it('has at least one answer for each route listed as having them, and none for the others', () => {
    for (const [directory, entry] of Object.entries(ROUTE_FILES)) {
      const count = ANSWERS.filter((answer) => answer.route === `/${directory}`).length;
      if (entry.answers === 'listed') expect(count, directory).toBeGreaterThan(0);
      else expect(count, directory).toBe(0);
    }
  });

  it('names a place only for a listed answer, and only a place of the table', () => {
    const ids = ANSWERS.map((answer) => answer.id);
    const places: string[] = Object.values(PLACES);
    expect(Object.keys(PLACE_OF).length).toBeGreaterThan(0);
    for (const [id, place] of Object.entries(PLACE_OF)) {
      expect(ids, id).toContain(id);
      expect(places, id).toContain(place);
    }
    expect(ANSWERS.filter((answer) => answer.place !== undefined).length).toBe(Object.keys(PLACE_OF).length);
  });

  it('gives every answer its own id, and a route that exists or a helper file', () => {
    const ids = ANSWERS.map((answer) => answer.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const answer of ANSWERS) {
      if (answer.group === 'shared-helpers') expect(answer.route).toMatch(/^lib\//);
      else expect(Object.keys(ROUTE_FILES), answer.id).toContain(answer.route.slice(1));
    }
  });
});
