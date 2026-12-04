import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLoader } from './helpers/load.mjs';

// Terms in start order; only the two calls the helper makes are faked.
const terms = [
    { id: 3, startDate: new Date('2025-01-28T00:00:00Z') },
    { id: 4, startDate: new Date('2025-07-01T00:00:00Z') },
    { id: 5, startDate: new Date('2026-01-20T00:00:00Z') }
];
globalThis.__TEST_DB__ = {
    term: {
        findUnique: async ({ where }) => terms.find((t) => t.id === where.id) ?? null,
        findFirst: async ({ where }) => terms.filter((t) => t.startDate > where.startDate.gt).sort((a, b) => a.startDate - b.startDate)[0] ?? null
    }
};
const file = 'service/attendance.term.service/attendance.term.window.ts';
const { termAttendanceDateFilter } = await createLoader([file])(file);

describe("student Attendance tab: one term's dates (4 Dec 2026)", () => {
    it('an old term stops where the next term starts (it used to run on to today)', async () => {
        assert.deepEqual(await termAttendanceDateFilter(4), { gte: terms[1].startDate, lt: terms[2].startDate });
        assert.deepEqual(await termAttendanceDateFilter(3), { gte: terms[0].startDate, lt: terms[1].startDate });
    });
    it('the latest (current) term has no end, as before', async () => {
        assert.deepEqual(await termAttendanceDateFilter(5), { gte: terms[2].startDate });
    });
    it('an unknown term gives no date limit, as before', async () => {
        assert.deepEqual(await termAttendanceDateFilter(99), {});
    });
});
