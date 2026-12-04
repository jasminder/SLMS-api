import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createLoader } from './helpers/load.mjs';

// A small in-memory stand-in for the few Prisma calls the "add missing classwork / homework" service makes.
function makeDb() {
    const db = {
        calls: [],
        data: {},
        reset(over = {}) {
            this.calls = [];
            this.data = {
                tsl: { id: 101, subjectId: 7, term: { id: 5, currentTerm: true }, subject: { name: 'punjabi' }, level: { name: '5.Jhnab' } },
                section: { id: 166, name: 'ਝਨਾਬ 3' },
                timetable: {
                    day: 'SUNDAY',
                    timetableSlots: [{ termSubjectLevelId: 101, sectionId: 166, classroom: { name: 'Room A' }, timeSlot: { timeRange: '10:00 AM - 11:00 AM' } }]
                },
                assignment: { teacherId: 42 },
                existing: 0,
                roll: [{ studentId: 1 }, { studentId: 2 }, { studentId: 2 }],
                ...over
            };
            this.created = { homework: [], classwork: [], studentHomework: [], studentClasswork: [], history: [] };
        }
    };
    const log = (name, args) => db.calls.push({ name, args });
    db.termSubjectLevel = { findUnique: async (a) => (log('tsl', a), db.data.tsl) };
    db.section = { findUnique: async (a) => (log('section', a), db.data.section) };
    db.timetable = { findFirst: async (a) => (log('timetable', a), db.data.timetable) };
    db.teacherClassAssignment = { findFirst: async (a) => (log('assignment', a), db.data.assignment) };
    db.homework = {
        count: async (a) => (log('homework.count', a), db.data.existing),
        create: async (a) => (db.created.homework.push(a.data), { id: 900, ...a.data })
    };
    db.classwork = {
        count: async (a) => (log('classwork.count', a), db.data.existing),
        create: async (a) => (db.created.classwork.push(a.data), { id: 800, ...a.data })
    };
    db.studentClassAssignment = { findMany: async (a) => (log('roll', a), db.data.roll) };
    db.studentHomework = { createMany: async (a) => (db.created.studentHomework.push(a), { count: a.data.length }) };
    db.studentClasswork = { createMany: async (a) => (db.created.studentClasswork.push(a), { count: a.data.length }) };
    db.classRecordEdit = { create: async (a) => (db.created.history.push(a.data), a.data) };
    db.$transaction = async (fn) => fn(db);
    return db;
}

const db = makeDb();
globalThis.__TEST_DB__ = db;
const load = createLoader(['service/class.record.add.service/class.record.add.service.ts']);
const { addClassRecordItem, schoolTime, schoolToday, checkAddInput } = await load('service/class.record.add.service/class.record.add.service.ts');

const NOW = new Date('2026-12-04T02:00:00Z'); // Friday 4 Dec, 1 pm in Sydney
const ADMIN = { userId: 3, email: 'office@school.example' };
const hw = (over = {}) => ({ kind: 'HOMEWORK', date: '2026-11-22', termSubjectLevelId: 101, sectionId: 166, title: 'Page 4', description: 'Read page 4', attachments: ['hw/file.pdf'], ...over });
const failsWith = (promise, statusCode, text) =>
    assert.rejects(promise, (e) => {
        assert.equal(e.statusCode, statusCode, e.message);
        if (text) assert.match(e.message, text);
        return true;
    });

beforeEach(() => db.reset());

describe('school time helpers', () => {
    it('midday and 8:30 pm in Sydney, summer and winter', () => {
        assert.equal(schoolTime('2026-11-22', 12).toISOString(), '2026-11-22T01:00:00.000Z'); // daylight saving (+11)
        assert.equal(schoolTime('2026-06-14', 12).toISOString(), '2026-06-14T02:00:00.000Z'); // standard time (+10)
        assert.equal(schoolTime('2026-11-22', 20, 30).toISOString(), '2026-11-22T09:30:00.000Z');
    });
    it("today's date is the Sydney date", () => {
        assert.equal(schoolToday(new Date('2026-12-04T15:00:00Z')), '2026-12-05'); // 2 am Saturday in Sydney
        assert.equal(schoolToday(NOW), '2026-12-04');
    });
});

describe('request checks', () => {
    it('refuses a wrong kind, a bad or future date, an empty text and files on classwork', () => {
        const today = '2026-12-04';
        assert.throws(() => checkAddInput(hw({ kind: 'NOTICE' }), today), /classwork or homework/);
        assert.throws(() => checkAddInput(hw({ date: '2026-02-30' }), today), /valid class date/);
        assert.throws(() => checkAddInput(hw({ date: '2026-12-06' }), today), /today or an earlier/);
        assert.throws(() => checkAddInput(hw({ description: '   ' }), today), /Write what was done/);
        assert.throws(() => checkAddInput(hw({ kind: 'CLASSWORK' }), today), /only be added to homework/);
        assert.equal(checkAddInput(hw({ kind: 'classwork', attachments: [] }), today).kind, 'CLASSWORK');
        assert.equal(checkAddInput(hw({ title: '  ' }), today).title, 'No title');
        assert.equal(checkAddInput(hw({ date: today }), today).date, today); // today is allowed
    });
});

describe('adding homework for a past class day', () => {
    it('saves it under the class teacher, dated to the class day, and gives it to the class without a notification', async () => {
        const result = await addClassRecordItem(hw(), ADMIN, NOW);
        assert.deepEqual(result, { kind: 'HOMEWORK', id: 900, date: '2026-11-22', teacherId: 42, studentsGiven: 2 });

        const [item] = db.created.homework;
        assert.equal(item.teacherId, 42);
        assert.equal(item.adminId, null);
        assert.equal(item.uploadedUserRole, 'TEACHER');
        assert.equal(item.subjectId, 7);
        assert.equal(item.createdAt.toISOString(), '2026-11-22T01:00:00.000Z');
        assert.equal(item.updatedAt.getTime(), item.createdAt.getTime()); // no false "Edited"
        assert.deepEqual(item.attachments, ['hw/file.pdf']);

        const [rows] = db.created.studentHomework;
        assert.equal(rows.skipDuplicates, true);
        assert.deepEqual(
            rows.data.map((r) => r.studentId),
            [1, 2]
        ); // each student once
        assert.equal(rows.data[0].sendDate.toISOString(), '2026-11-22T09:30:00.000Z');
        assert.equal(rows.data[0].className, 'punjabi 5.Jhnab ਝਨਾਬ 3');
        assert.equal(rows.data[0].roomName, 'Room A');
        assert.equal(rows.data[0].classTime, '10:00 AM - 11:00 AM');

        const [history] = db.created.history;
        assert.equal(history.kind, 'HOMEWORK');
        assert.equal(history.recordId, 900);
        assert.equal(history.field, 'added');
        assert.equal(history.editorRole, 'ADMIN');
        assert.equal(history.editorEmail, 'office@school.example');
        assert.match(history.newValue, /no notification/);

        // Only current, active students of this class; the class's Sunday timetable; the newest teacher assignment.
        const roll = db.calls.find((c) => c.name === 'roll').args.where;
        assert.deepEqual(roll, { termSubjectLevelId: 101, sectionId: 166, isCurrentlyAssigned: true, student: { isActive: true, role: 'STUDENT' } });
        assert.equal(db.calls.find((c) => c.name === 'timetable').args.where.day, 'SUNDAY');
        assert.deepEqual(db.calls.find((c) => c.name === 'assignment').args.orderBy, { id: 'desc' });
    });

    it('classwork is text only and gets student classwork rows', async () => {
        const result = await addClassRecordItem(hw({ kind: 'CLASSWORK', attachments: [] }), ADMIN, NOW);
        assert.equal(result.id, 800);
        assert.equal(db.created.classwork[0].teacherId, 42);
        assert.equal(db.created.classwork[0].dueDate.toISOString(), '2026-11-22T01:00:00.000Z');
        assert.equal(db.created.studentClasswork[0].data.length, 2);
        assert.equal(db.created.homework.length, 0);
    });

    it('a class with no students still saves the item', async () => {
        db.reset({ roll: [] });
        const result = await addClassRecordItem(hw(), ADMIN, NOW);
        assert.equal(result.studentsGiven, 0);
        assert.equal(db.created.studentHomework.length, 0);
    });
});

describe('refusals (nothing is saved)', () => {
    const nothingSaved = () => {
        assert.equal(db.created.homework.length + db.created.classwork.length, 0);
        assert.equal(db.created.history.length, 0);
    };
    it('homework already exists for that class and day', async () => {
        db.reset({ existing: 1 });
        await failsWith(addClassRecordItem(hw(), ADMIN, NOW), 409, /already has homework.*Edit/);
        nothingSaved();
    });
    it('class not in the current term', async () => {
        db.reset({ tsl: { id: 101, subjectId: 7, term: { currentTerm: false }, subject: { name: 'p' }, level: { name: 'l' } } });
        await failsWith(addClassRecordItem(hw(), ADMIN, NOW), 400, /current term/);
        nothingSaved();
    });
    it('class not on the timetable that day', async () => {
        db.reset({ timetable: { timetableSlots: [] } });
        await failsWith(addClassRecordItem(hw(), ADMIN, NOW), 400, /not on the timetable/);
        nothingSaved();
    });
    it('class with no teacher', async () => {
        db.reset({ assignment: null });
        await failsWith(addClassRecordItem(hw(), ADMIN, NOW), 400, /no teacher assigned/);
        nothingSaved();
    });
    it('a future date', async () => {
        await failsWith(addClassRecordItem(hw({ date: '2026-12-06' }), ADMIN, NOW), 400, /today or an earlier/);
        nothingSaved();
    });
});
