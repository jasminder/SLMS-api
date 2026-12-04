import { Day } from '@prisma/client';
import { customError } from '../../utils/customError';
import { db } from '../../utils/db.server';

/**
 * Admin adds missing classwork or homework for a past class day from Class Records.
 *
 * Decisions (4 Dec 2026):
 *  - The item is saved under the CLASS TEACHER (as if the teacher had added it); the ClassRecordEdit history records that an
 *    admin added it, with the admin's email.
 *  - It is dated to the picked class day, so it appears on that day in Class Records and in the student report.
 *  - It is given straight to the class's current students (the same rows the normal Send makes), with NO notification and
 *    NO parent email. Same approach as the 22 Nov Jhnab 3 backfill.
 *  - Files only on homework. Classwork is text only (D3).
 *  - Refused when that kind of item already exists for the class on that day (use Edit instead), so a double click cannot
 *    make two.
 */

export type AddKind = 'HOMEWORK' | 'CLASSWORK';
export type AddClassRecordInput = {
    kind: string;
    date: string;
    termSubjectLevelId: number;
    sectionId: number;
    title?: string | null;
    description: string;
    attachments?: string[];
};
export type AdminEditor = { userId?: number; email?: string };

const SCHOOL_TZ = 'Australia/Sydney';
const DAYS_OF_WEEK: Day[] = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

/** Today's calendar date at the school, YYYY-MM-DD. */
export function schoolToday(now: Date = new Date()): string {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: SCHOOL_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The instant of a wall-clock time on a calendar date at the school (handles daylight saving). */
export function schoolTime(date: string, hour: number, minute = 0): Date {
    const [y, m, d] = date.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d, hour, minute);
    // Offset of the school's zone at that moment: read the guess back as Sydney wall time and compare.
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: SCHOOL_TZ,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric'
    }).formatToParts(new Date(guess));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const asWall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    return new Date(guess - (asWall - guess));
}

/** The same day window Class Records uses to list items for a date (see findAll*ByTermAndSectionForAdmin). */
export function classRecordDayRange(date: string) {
    const base = new Date(date);
    const day = isNaN(base.getTime()) ? new Date() : base;
    const start = new Date(day);
    start.setHours(0, 0, 0, 0);
    const end = new Date(day);
    end.setHours(23, 59, 59, 999);
    return { start, end };
}

function dayOf(date: string): Day {
    const [y, m, d] = date.split('-').map(Number);
    return DAYS_OF_WEEK[new Date(y, m - 1, d).getDay()];
}

/** Checks on the request itself, before any database work. Returns the cleaned values. */
export function checkAddInput(input: AddClassRecordInput, today: string) {
    const kind = String(input.kind ?? '').toUpperCase();
    if (kind !== 'HOMEWORK' && kind !== 'CLASSWORK') throw customError('Choose classwork or homework.', 'fail', 400, true);
    const date = String(input.date ?? '');
    const [y, m, d] = date.split('-').map(Number);
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) === date;
    if (!valid) throw customError('Pick a valid class date.', 'fail', 400, true);
    if (date > today) throw customError('You can only add work for today or an earlier class day.', 'fail', 400, true);
    if (!Number.isInteger(input.termSubjectLevelId) || !Number.isInteger(input.sectionId)) throw customError('The class is missing.', 'fail', 400, true);
    const description = String(input.description ?? '').trim();
    if (!description) throw customError('Write what was done in class or the homework details.', 'fail', 400, true);
    const title = String(input.title ?? '').trim() || 'No title';
    const attachments = (input.attachments ?? []).filter((a) => typeof a === 'string' && a.trim() !== '');
    if (kind === 'CLASSWORK' && attachments.length > 0) throw customError('Files can only be added to homework.', 'fail', 400, true);
    return { kind: kind as AddKind, date, title, description, attachments };
}

export async function addClassRecordItem(input: AddClassRecordInput, editor: AdminEditor, now: Date = new Date()) {
    const { kind, date, title, description, attachments } = checkAddInput(input, schoolToday(now));
    const { termSubjectLevelId, sectionId } = input;

    const termSubjectLevel = await db.termSubjectLevel.findUnique({
        where: { id: termSubjectLevelId },
        include: { term: true, subject: true, level: true }
    });
    if (!termSubjectLevel) throw customError('Class not found.', 'fail', 404, true);
    if (!termSubjectLevel.term?.currentTerm) throw customError('Work can only be added for classes in the current term.', 'fail', 400, true);

    const section = await db.section.findUnique({ where: { id: sectionId } });
    if (!section) throw customError('Class not found.', 'fail', 404, true);

    // The class must be on that day's timetable (the same rule Class Records uses to list it). Room and timing come from it.
    const timetable = await db.timetable.findFirst({
        where: { day: dayOf(date), isActive: true },
        include: { timetableSlots: { include: { timeSlot: true, classroom: true } } }
    });
    const slot = (timetable?.timetableSlots ?? []).find((s) => s.termSubjectLevelId === termSubjectLevelId && s.sectionId === sectionId);
    if (!slot) throw customError('This class is not on the timetable for that day.', 'fail', 400, true);

    // The class teacher: same choice as Class Records (the newest assignment for the class).
    const assignment = await db.teacherClassAssignment.findFirst({
        where: { termSubjectLevelId, sectionId },
        orderBy: { id: 'desc' }
    });
    if (!assignment) throw customError('This class has no teacher assigned, so the work cannot be saved under a teacher.', 'fail', 400, true);
    const teacherId = assignment.teacherId;

    const { start, end } = classRecordDayRange(date);
    const sameDay = { termSubjectLevelId, sectionId, createdAt: { gte: start, lte: end } };
    const existing = kind === 'HOMEWORK' ? await db.homework.count({ where: sameDay }) : await db.classwork.count({ where: sameDay });
    if (existing > 0) {
        throw customError(
            `This class already has ${kind === 'HOMEWORK' ? 'homework' : 'classwork'} on that day. Use Edit on it instead.`,
            'fail',
            409,
            true
        );
    }

    // Current students of the class, as in the 22 Nov backfill.
    const roll = await db.studentClassAssignment.findMany({
        where: { termSubjectLevelId, sectionId, isCurrentlyAssigned: true, student: { isActive: true, role: 'STUDENT' } },
        select: { studentId: true }
    });
    const studentIds = [...new Set(roll.map((r) => r.studentId))];

    const createdAt = schoolTime(date, 12); // midday on the class day: inside the Class Records window and the report's school day
    const sendDate = schoolTime(date, 20, 30); // the time the normal Send uses
    const className = `${termSubjectLevel.subject.name} ${termSubjectLevel.level.name} ${section.name}`;
    const roomName = slot.classroom?.name ?? '';
    const classTime = slot.timeSlot?.timeRange ?? '';
    const itemData = {
        subjectId: termSubjectLevel.subjectId,
        sectionId,
        termSubjectLevelId,
        teacherId,
        adminId: null,
        uploadedUserRole: 'TEACHER',
        title,
        description,
        attachments,
        createdAt,
        updatedAt: createdAt // equal, so teacher lists do not show "Edited"
    };
    const historyNote = `Added by admin for ${date}; given to ${studentIds.length} students; no notification sent`;

    return db.$transaction(async (tx) => {
        let id: number;
        if (kind === 'HOMEWORK') {
            const item = await tx.homework.create({ data: itemData });
            id = item.id;
            if (studentIds.length > 0) {
                await tx.studentHomework.createMany({
                    data: studentIds.map((studentId) => ({ studentId, homeworkId: id, sendDate, className, roomName, classTime })),
                    skipDuplicates: true
                });
            }
        } else {
            const item = await tx.classwork.create({ data: { ...itemData, dueDate: createdAt } });
            id = item.id;
            if (studentIds.length > 0) {
                await tx.studentClasswork.createMany({
                    data: studentIds.map((studentId) => ({ studentId, classworkId: id, sendDate, className, roomName, classTime })),
                    skipDuplicates: true
                });
            }
        }
        await tx.classRecordEdit.create({
            data: { kind, recordId: id, field: 'added', oldValue: null, newValue: historyNote, editorRole: 'ADMIN', editorUserId: editor.userId ?? null, editorEmail: editor.email ?? null }
        });
        return { kind, id, date, teacherId, studentsGiven: studentIds.length };
    });
}
