import { AttendanceStatus } from '@prisma/client';
import { db } from '../../../utils/db.server';

export async function fetchStudentHomework(studentId: number, termSubjectLevelId: number, sectionId: number) {
    const currentTerm = await db.term.findFirst({
        where: { currentTerm: true },
        // select: { startDate: true }
    });

    if (!currentTerm) {
        throw new Error('No current term found');
    }

    const startDate = currentTerm.startDate;
    const studentCourseDetails = await db.student.findUnique({
        where: {
            id: studentId
        },
        include: {
            studentHomework: {
                where: {
                    homework: {
                        termSubjectLevelId: termSubjectLevelId
                    }
                },
                include: {
                    homework: {
                        include: {
                            teacher: {
                                include: { teacherPersonalDetails: true }
                            }
                        }
                    }
                }
            },
            studentClasswork: {
                where: {
                    classwork: {
                        termSubjectLevelId: termSubjectLevelId
                    }
                },
                include: {
                    classwork: {
                        include: {
                            teacher: {
                                include: { teacherPersonalDetails: true }
                            }
                        }
                    }
                }
            },
            feedback: {
                where: {
                    termSubjectLevelId: termSubjectLevelId
                }
            }
        }
    });
    const specificDate = new Date('2024-05-25T00:00:00Z');
    const allAutomatedEmails = await db.automatedMailForParents.findMany({
        where: {
            studentId,
            sendDate: {
                gt: specificDate
            }
        }
    });
    const schoolCA = await db.schoolCheckInAttendance.findMany({
        where: {
            studentId,
        },
        select: {
            date: true,
            classAttendance: {
                where: {
                    studentClassAssignment: {
                        termSubjectLevelId
                    }
                },
                select: {
                    date: true,
                    attendanceStatus: true
                }
            }
        }
    });

    return { studentCourseDetails, allAutomatedEmails, schoolCA };
}
export async function fetchStudentReport(studentId: number) {
    const currentTerm = await db.term.findFirst({
        where: { currentTerm: true },
        select: { startDate: true }
    });

    if (!currentTerm) {
        throw new Error('No current term found');
    }

    const startDate = currentTerm.startDate;
    const studentCourseDetails = await db.student.findUnique({
        where: {
            id: studentId
        },
        include: {
            studentHomework: {
                where: {
                    homework: {
                        createdAt: {
                            gte: startDate
                        }
                    },
                    createdAt: {
                        gte: startDate
                    }
                },
                // Without an explicit order Postgres returns heap order, which can change
                // between requests. Consumers that group these rows would otherwise pick an
                // arbitrary row as the group's representative. sendDate is nullable, and a
                // plain DESC would sort NULLs first in Postgres, so pin them last.
                orderBy: [{ sendDate: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
                include: {
                    homework: {
                        include: {
                            subject: true,
                            teacher: {
                                include: {
                                    teacherPersonalDetails: true
                                }
                            }
                        }
                    }
                }
            },
            studentClasswork: {
                where: {
                    classwork: {
                        createdAt: {
                            gte: startDate
                        }
                    },
                    createdAt: {
                        gte: startDate
                    }
                },
                orderBy: [{ sendDate: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
                include: {
                    classwork: {
                        include: {
                            // Mirrors the homework include so clients can resolve a
                            // classwork item's subject the same way.
                            subject: true,
                            teacher: {
                                include: { teacherPersonalDetails: true }
                            }
                        }
                    }
                }
            },
            feedback: {
                where: {
                    createdAt: {
                        gte: startDate
                    }
                }
            }
        }
    });
    const specificDate = new Date('2024-05-25T00:00:00Z');
    const allAutomatedEmails = await db.automatedMailForParents.findMany({
        where: {
            studentId,
            sendDate: {
                gt: specificDate
            }
        }
    });
    const schoolCA = await db.schoolCheckInAttendance.findMany({
        where: {
            studentId,
            date: {
                gt: startDate
            }
        },
        include: {
            classAttendance: {
                include: {
                    studentClassAssignment: true
                },
                where: {
                    date: {
                        gte: startDate
                    }
                }
            }
        }
    });

    return { studentCourseDetails, allAutomatedEmails, schoolCA };
}

/** The school's calendar day (YYYY-MM-DD in Sydney) for a stored timestamp, whatever the server's own timezone. */
const sydneyDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(d);

const teacherInclude = { teacher: { select: { teacherPersonalDetails: { select: { firstName: true, lastName: true } } } } } as const;

/**
 * One student's report for one class (term subject level + section), built on the server so every viewer,
 * in any country, sees the same days.
 *
 * - Days: every class-register day for this class, plus days classwork or feedback was sent for it.
 *   Homework is shown on the day it was sent when that day is in the report.
 * - Attendance: the class register entry for that day (PRESENT / ABSENT / LEAVE), or null when the
 *   register has no entry ("Not marked"). Never defaults to present.
 * - Section: the section the register entry / work belongs to. Only this section's days are listed,
 *   so a student moved between sections sees each section's days under that section's tab.
 * - Teacher: whoever created that day's classwork or homework. Teachers have no assignment history,
 *   so days without work use the teacher of the nearest work in this section, else the current teacher.
 * - Term attendance: present / register entries for this class, the same figure as Attendance details.
 */
export async function fetchStudentClassReport(studentId: number, termSubjectLevelId: number, sectionId: number) {
    const [section, register, classworks, homeworks, feedbacks, currentTeacher] = await Promise.all([
        db.section.findUnique({ where: { id: sectionId }, select: { id: true, name: true } }),
        db.classAttendance.findMany({
            where: { studentClassAssignment: { studentId, termSubjectLevelId, sectionId } },
            select: { id: true, date: true, attendanceStatus: true, SchoolDay: { select: { schoolOperatedDate: true } } }
        }),
        db.studentClasswork.findMany({
            where: { studentId, sendDate: { not: null }, classwork: { termSubjectLevelId, sectionId } },
            orderBy: { id: 'asc' },
            select: { id: true, sendDate: true, classwork: { select: { id: true, description: true, attachments: true, ...teacherInclude } } }
        }),
        db.studentHomework.findMany({
            where: { studentId, sendDate: { not: null }, homework: { termSubjectLevelId, sectionId } },
            orderBy: { id: 'asc' },
            select: { id: true, sendDate: true, homework: { select: { id: true, description: true, attachments: true, ...teacherInclude } } }
        }),
        db.feedback.findMany({
            where: { studentId, termSubjectLevelId, OR: [{ sectionId }, { sectionId: null }] },
            orderBy: { id: 'asc' },
            select: { id: true, sendDate: true, content: true }
        }),
        db.teacherClassAssignment.findFirst({
            where: { termSubjectLevelId, sectionId },
            orderBy: { id: 'desc' },
            select: { teacher: teacherInclude.teacher }
        })
    ]);

    type Teacher = { teacherPersonalDetails: { firstName: string; lastName: string } | null } | null;
    const days = new Map<string, {
        date: string;
        attendanceStatus: AttendanceStatus | null;
        studentClasswork: typeof classworks;
        studentHomework: typeof homeworks;
        feedback: typeof feedbacks;
    }>();
    const day = (key: string) => {
        let row = days.get(key);
        if (!row) {
            row = { date: key, attendanceStatus: null, studentClasswork: [], studentHomework: [], feedback: [] };
            days.set(key, row);
        }
        return row;
    };

    for (const ca of register) day(sydneyDay(ca.SchoolDay?.schoolOperatedDate ?? ca.date)).attendanceStatus = ca.attendanceStatus;
    for (const cw of classworks) day(sydneyDay(cw.sendDate!)).studentClasswork.push(cw);
    for (const fb of feedbacks) day(sydneyDay(fb.sendDate)).feedback.push(fb);
    for (const hw of homeworks) days.get(sydneyDay(hw.sendDate!))?.studentHomework.push(hw);

    const rows = [...days.values()].sort((a, b) => b.date.localeCompare(a.date));

    // Teacher per day: that day's work, else the nearest day with work in this section, else the current teacher.
    const workTeacher = (r: (typeof rows)[number]): Teacher =>
        r.studentClasswork.find((cw) => cw.classwork.teacher)?.classwork.teacher ??
        r.studentHomework.find((hw) => hw.homework.teacher)?.homework.teacher ??
        null;
    const withWork = rows.map((r, i) => ({ i, t: workTeacher(r) })).filter((x) => x.t);
    const result = rows.map((r, i) => {
        let teacher = workTeacher(r);
        let teacherSource: 'work' | 'nearestWork' | 'currentTeacher' | null = teacher ? 'work' : null;
        if (!teacher && withWork.length) {
            const nearest = withWork.reduce((best, x) => (Math.abs(x.i - i) < Math.abs(best.i - i) ? x : best));
            teacher = nearest.t;
            teacherSource = 'nearestWork';
        }
        if (!teacher && currentTeacher?.teacher) {
            teacher = currentTeacher.teacher;
            teacherSource = 'currentTeacher';
        }
        return { ...r, sectionName: section?.name ?? null, teacher, teacherSource };
    });

    const present = register.filter((ca) => ca.attendanceStatus === 'PRESENT').length;
    return {
        section,
        rows: result,
        termAttendance: {
            present,
            total: register.length,
            percent: register.length ? Math.round((present / register.length) * 100) : null
        }
    };
}
