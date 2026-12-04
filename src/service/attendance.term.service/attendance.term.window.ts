import { db } from '../../utils/db.server';

/**
 * The dates that belong to one term, for reading a student's check-in attendance (4 Dec 2026: admin can pick an old term
 * on the student's Attendance tab). A term runs from its start date until the next term starts. The latest term has no
 * end, so the current term still runs to today, as before. Unknown term: no lower bound either (same as before).
 */
export async function termAttendanceDateFilter(termId: number): Promise<{ gte?: Date; lt?: Date }> {
    const term = await db.term.findUnique({ where: { id: termId }, select: { startDate: true } });
    if (!term) return {};
    const nextTerm = await db.term.findFirst({
        where: { startDate: { gt: term.startDate } },
        orderBy: { startDate: 'asc' },
        select: { startDate: true }
    });
    return nextTerm ? { gte: term.startDate, lt: nextTerm.startDate } : { gte: term.startDate };
}
