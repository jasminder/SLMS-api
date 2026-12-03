/**
 * Direct debit run by the office (client decision, 1 Dec 2026), and instalment plans on invoices.
 *
 * - Ready to debit: every unpaid invoice (or open instalment of one) of a family with a direct debit, due on or before
 *   a date the office picks. Rows that cannot be debited are listed too, with the reason, so nobody goes missing silently.
 * - Run: the office ticks rows and presses Run. Each row is re-checked against the database at that moment (the list may
 *   be stale) and debited on its own; one DirectDebitRun records who ran what.
 * - Instalment plan: an invoice can be split into instalments, each with a due date and amount. The invoice keeps its
 *   amount and balance; a cleared instalment is one more payment line and lowers the balance. Open instalments must add
 *   up to the balance (less any instalment being debited); when the invoice is adjusted afterwards the plan is flagged
 *   and its rows are held until the office fixes it, so a debit can never exceed what is owed.
 */
import { InvoiceInstalmentStatus, PaymentStatus, Prisma } from '@prisma/client';
import { db } from '../../utils/db.server';
import { customError } from '../../utils/customError';
import { sendDirectDebitEmail } from './directDebitEmails.service';
import { getDirectDebitSettings } from './directDebitSettings.service';
import { debitRow, DebitOutcome, familyStudents, fmtDate, log, money, startOfDay, studentName } from './directDebit.service';

/** Stripe's weekly BECS processing limit on the live account (A$93,328.83 on 30 Nov 2026). Override with the env. */
export const WEEKLY_LIMIT = Number(process.env.DIRECT_DEBIT_WEEKLY_LIMIT ?? 93328.83);

const OPEN: InvoiceInstalmentStatus[] = ['UPCOMING', 'FAILED'];
const norm = (e: string) => e.trim().toLowerCase();

export type ReadyRow = {
    key: string;
    feePaymentId: number;
    instalmentId: number | null;
    instalmentNumber: number | null;
    instalmentCount: number | null;
    invoiceNumber: string | null;
    invoiceName: string;
    studentId: number;
    akaalId: number | null;
    studentName: string;
    familyEmail: string;
    mandateId: number;
    bankLast4: string | null;
    dueDate: Date;
    amount: number;
    invoiceBalance: number;
    lastFailure: string | null;
    ready: boolean;
    reason: string | null;
};

type ListOptions = { dueBy?: Date; termId?: number; search?: string };

/** Families with a usable or paused mandate, and their active students, in a few queries. */
async function mandatesWithStudents() {
    const mandates = await db.directDebitMandate.findMany({
        where: { status: { in: ['ACTIVE', 'PAUSED'] }, stripeMandateId: { not: null } },
        select: { id: true, email: true, status: true, bankLast4: true, stripeCustomerId: true, stripePaymentMethodId: true, stripeMandateId: true }
    });
    if (!mandates.length) return { mandates, students: [] as Awaited<ReturnType<typeof loadStudents>> };
    return { mandates, students: await loadStudents(mandates.map((m) => m.email)) };
}

async function loadStudents(emails: string[]) {
    return db.student.findMany({
        where: {
            role: 'STUDENT',
            isActive: true,
            personalDetails: { OR: emails.map((e) => ({ email: { equals: e.trim(), mode: 'insensitive' as const } })) }
        },
        select: { id: true, akaalId: true, creditBalance: true, personalDetails: { select: { firstName: true, lastName: true, email: true } } }
    });
}

/**
 * Every row the office could debit, due on or before `dueBy` (default: end of today). Each row says whether it is ready
 * and, if not, why. Called again by runSelected at run time, so the checks here are the checks that guard a debit.
 */
export async function listReadyToDebit(opts: ListOptions = {}) {
    const settings = await getDirectDebitSettings();
    const dueBy = opts.dueBy ?? new Date();
    const dueByEnd = startOfDay(dueBy);
    dueByEnd.setHours(23, 59, 59, 999);

    const { mandates, students } = await mandatesWithStudents();
    const access = settings.access === 'ALL_FAMILIES' ? null : new Set((await db.directDebitFamilyAccess.findMany({ select: { email: true } })).map((a) => a.email));
    const mandateByEmail = new Map(mandates.map((m) => [norm(m.email), m]));
    const studentById = new Map(students.map((s) => [s.id, s]));

    const invoiceWhere: Prisma.FeePaymentWhereInput = {
        studentTermFee: { studentId: { in: students.map((s) => s.id) } },
        dueAmount: { gt: 0 },
        status: { not: PaymentStatus.PAID },
        ...(opts.termId ? { feeTemplate: { termId: opts.termId } } : {})
    };
    const invoices = students.length
        ? await db.feePayment.findMany({
              where: invoiceWhere,
              orderBy: { dueDate: 'asc' },
              select: {
                  id: true,
                  invoiceId: true,
                  dueDate: true,
                  dueAmount: true,
                  directDebitInFlight: true,
                  studentTermFee: { select: { studentId: true } },
                  feeTemplate: { select: { invoiceName: true } },
                  instalments: { where: { status: { not: 'CANCELLED' } }, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] }
              }
          })
        : [];
    const lastFailures = await db.directDebitCharge.findMany({
        where: { feePaymentId: { in: invoices.map((i) => i.id) }, status: 'FAILED' },
        orderBy: { updatedAt: 'desc' },
        select: { feePaymentId: true, instalmentId: true, failureMessage: true }
    });
    const failureFor = (feePaymentId: number, instalmentId: number | null) =>
        lastFailures.find((f) => f.feePaymentId === feePaymentId && (instalmentId === null || f.instalmentId === instalmentId))?.failureMessage ?? null;

    const q = opts.search?.trim().toLowerCase() ?? '';
    const rows: ReadyRow[] = [];
    for (const inv of invoices) {
        const st = studentById.get(inv.studentTermFee?.studentId ?? -1);
        if (!st?.personalDetails) continue;
        const familyEmail = norm(st.personalDetails.email);
        const mandate = mandateByEmail.get(familyEmail);
        if (!mandate) continue;
        const studentName = `${st.personalDetails.firstName} ${st.personalDetails.lastName}`.trim();
        if (q && !`${studentName} ${st.akaalId ?? ''} ${familyEmail} ${inv.invoiceId ?? ''} ${inv.feeTemplate?.invoiceName ?? ''}`.toLowerCase().includes(q)) continue;

        const invoiceName = inv.feeTemplate?.invoiceName ?? `Invoice #${inv.id}`;
        const familyReason = !settings.enabled
            ? 'Direct debit is switched off (Settings tab)'
            : access && !access.has(familyEmail)
              ? 'Family is not on the Family access list'
              : mandate.status === 'PAUSED'
                ? 'Direct debit is paused for this family'
                : st.creditBalance > 0
                  ? `Student has ${money(st.creditBalance)} credit on account: apply it first`
                  : inv.directDebitInFlight
                    ? 'A debit for this invoice is already in progress'
                    : null;
        const common = {
            feePaymentId: inv.id,
            invoiceNumber: inv.invoiceId,
            invoiceName,
            studentId: st.id,
            akaalId: st.akaalId,
            studentName,
            familyEmail,
            mandateId: mandate.id,
            bankLast4: mandate.bankLast4,
            invoiceBalance: inv.dueAmount
        };

        if (inv.instalments.length) {
            const processing = inv.instalments.filter((i) => i.status === 'PROCESSING').reduce((sum, i) => sum + i.amount, 0);
            const open = inv.instalments.filter((i) => OPEN.includes(i.status));
            const planOk = open.reduce((sum, i) => sum + i.amount, 0) + processing === inv.dueAmount;
            for (const inst of open) {
                if (inst.dueDate > dueByEnd) continue;
                const reason = familyReason ?? (planOk ? null : `Plan no longer matches the invoice balance (${money(inv.dueAmount)}): edit the plan`);
                rows.push({
                    ...common,
                    key: `i${inst.id}`,
                    instalmentId: inst.id,
                    instalmentNumber: inst.number,
                    instalmentCount: inv.instalments.length,
                    dueDate: inst.dueDate,
                    amount: Math.min(inst.amount, inv.dueAmount),
                    lastFailure: inst.status === 'FAILED' ? failureFor(inv.id, inst.id) : null,
                    ready: !reason,
                    reason
                });
            }
        } else if (inv.dueDate <= dueByEnd) {
            rows.push({
                ...common,
                key: `f${inv.id}`,
                instalmentId: null,
                instalmentNumber: null,
                instalmentCount: null,
                dueDate: inv.dueDate,
                amount: inv.dueAmount,
                lastFailure: failureFor(inv.id, null),
                ready: !familyReason,
                reason: familyReason
            });
        }
    }
    rows.sort((a, b) => a.familyEmail.localeCompare(b.familyEmail) || a.studentName.localeCompare(b.studentName) || +a.dueDate - +b.dueDate);

    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const week = await db.directDebitCharge.aggregate({ where: { createdAt: { gte: weekAgo }, status: { not: 'FAILED' } }, _sum: { amount: true } });
    return {
        enabled: settings.enabled,
        dueBy: dueByEnd,
        rows,
        weekUsed: week._sum.amount ?? 0,
        weeklyLimit: WEEKLY_LIMIT
    };
}

/** Office pressed Run: debit the chosen rows that are still ready. */
export async function runSelected(keys: string[], adminEmail: string) {
    const settings = await getDirectDebitSettings();
    if (!settings.enabled) throw customError('Direct debit is switched off. Switch it on in the Settings tab first.', 'fail', 400, true);
    const wanted = [...new Set(keys)];
    if (!wanted.length) throw customError('Select at least one row to debit.', 'fail', 400, true);

    // Far-future due date: a row the office saw must still be found even if it is not yet due by today's default.
    const fresh = await listReadyToDebit({ dueBy: new Date(Date.now() + 5 * 365 * 24 * 60 * 60 * 1000) });
    const byKey = new Map(fresh.rows.map((r) => [r.key, r]));
    const { mandates } = await mandatesWithStudents();
    const mandateById = new Map(mandates.map((m) => [m.id, m]));

    const run = await db.directDebitRun.create({ data: { runBy: adminEmail, rowCount: wanted.length } });
    const results: Array<{ key: string; label: string; ok: boolean; amount: number; message?: string }> = [];
    const startedByFamily = new Map<string, Array<{ row: ReadyRow; outcome: DebitOutcome }>>();
    const invoicesThisRun = new Set<number>();
    for (const key of wanted) {
        const row = byKey.get(key);
        if (!row) {
            results.push({ key, label: key, ok: false, amount: 0, message: 'no longer owing or no direct debit: skipped' });
            continue;
        }
        const label = `${row.studentName}: ${row.invoiceName}${row.instalmentNumber ? ` (instalment ${row.instalmentNumber} of ${row.instalmentCount})` : ''}`;
        const mandate = mandateById.get(row.mandateId);
        if (!row.ready || !mandate) {
            results.push({ key, label, ok: false, amount: row.amount, message: row.reason ?? 'not ready' });
            continue;
        }
        // One debit per invoice at a time: a second instalment of the same invoice waits for the first to clear.
        if (invoicesThisRun.has(row.feePaymentId)) {
            results.push({ key, label, ok: false, amount: row.amount, message: 'another instalment of this invoice is being debited in this run; run this one after it clears' });
            continue;
        }
        invoicesThisRun.add(row.feePaymentId);
        const outcome = await debitRow(
            mandate,
            { feePaymentId: row.feePaymentId, studentId: row.studentId, amount: row.amount, invoiceName: label, instalmentId: row.instalmentId },
            run.id
        );
        results.push({ key, label, ok: outcome.ok, amount: row.amount, message: outcome.message });
        if (outcome.ok) {
            const list = startedByFamily.get(row.familyEmail) ?? [];
            list.push({ row, outcome });
            startedByFamily.set(row.familyEmail, list);
        }
    }

    for (const [email, started] of startedByFamily) {
        const total = started.reduce((s, x) => s + x.row.amount, 0);
        await sendDirectDebitEmail('DEBIT_STARTED', email, {
            amount: money(total),
            bankLast4: started[0].row.bankLast4,
            invoiceCount: started.length,
            invoiceLines: started.map((x) => `- ${x.row.studentName}: ${rowTitle(x.row)}, ${money(x.row.amount)}`).join('\n')
        }).catch((e) => log('debit started email failed:', email, e?.message));
    }

    const ok = results.filter((r) => r.ok);
    const summary = `${ok.length} debit(s) started for ${money(ok.reduce((s, r) => s + r.amount, 0))}, ${results.length - ok.length} skipped`;
    await db.directDebitRun.update({
        where: { id: run.id },
        data: { started: ok.length, skipped: results.length - ok.length, total: ok.reduce((s, r) => s + r.amount, 0), summary }
    });
    log(`run ${run.id} by ${adminEmail}: ${summary}`);
    return { runId: run.id, summary, results };
}

const rowTitle = (r: Pick<ReadyRow, 'invoiceName' | 'instalmentNumber' | 'instalmentCount'>) =>
    `${r.invoiceName}${r.instalmentNumber ? ` (instalment ${r.instalmentNumber} of ${r.instalmentCount})` : ''}`;

/** Runs tab: recent runs with every debit they started and its current result. */
export async function listRuns(limit = 30) {
    const runs = await db.directDebitRun.findMany({
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 100),
        include: {
            charges: {
                orderBy: { id: 'asc' },
                include: { mandate: { select: { email: true } }, instalment: { select: { number: true } } }
            }
        }
    });
    const charges = runs.flatMap((r) => r.charges);
    const [students, invoices] = await Promise.all([
        db.student.findMany({
            where: { id: { in: [...new Set(charges.map((c) => c.studentId))] } },
            select: { id: true, akaalId: true, personalDetails: { select: { firstName: true, lastName: true } } }
        }),
        db.feePayment.findMany({
            where: { id: { in: [...new Set(charges.map((c) => c.feePaymentId))] } },
            select: { id: true, invoiceId: true, feeTemplate: { select: { invoiceName: true } }, _count: { select: { instalments: { where: { status: { not: 'CANCELLED' } } } } } }
        })
    ]);
    const sById = new Map(students.map((s) => [s.id, s]));
    const iById = new Map(invoices.map((i) => [i.id, i]));
    return runs.map((r) => ({
        id: r.id,
        runBy: r.runBy,
        createdAt: r.createdAt,
        rowCount: r.rowCount,
        started: r.started,
        skipped: r.skipped,
        total: r.total,
        summary: r.summary,
        charges: r.charges.map((c) => {
            const s = sById.get(c.studentId);
            const inv = iById.get(c.feePaymentId);
            return {
                id: c.id,
                feePaymentId: c.feePaymentId,
                studentId: c.studentId,
                akaalId: s?.akaalId ?? null,
                studentName: s?.personalDetails ? `${s.personalDetails.firstName} ${s.personalDetails.lastName}`.trim() : 'Student',
                familyEmail: c.mandate.email,
                invoiceNumber: inv?.invoiceId ?? null,
                invoiceName: inv?.feeTemplate?.invoiceName ?? `Invoice #${c.feePaymentId}`,
                instalmentNumber: c.instalment?.number ?? null,
                instalmentCount: c.instalmentId ? inv?._count.instalments ?? null : null,
                amount: c.amount,
                status: c.status,
                disputed: c.disputed,
                failureMessage: c.failureMessage,
                updatedAt: c.updatedAt
            };
        })
    }));
}

/** "Send notice": email each family what will be debited from the selected rows. Uses the editable REMINDER email. */
export async function sendNotices(keys: string[]) {
    const fresh = await listReadyToDebit({ dueBy: new Date(Date.now() + 5 * 365 * 24 * 60 * 60 * 1000) });
    const wanted = new Set(keys);
    const byFamily = new Map<string, ReadyRow[]>();
    for (const r of fresh.rows) {
        if (!wanted.has(r.key)) continue;
        const list = byFamily.get(r.familyEmail) ?? [];
        list.push(r);
        byFamily.set(r.familyEmail, list);
    }
    let emails = 0;
    for (const [email, rows] of byFamily) {
        const sent = await sendDirectDebitEmail('REMINDER', email, {
            bankLast4: rows[0].bankLast4,
            invoiceLines: rows.map((r) => `- ${r.studentName}: ${rowTitle(r)}, ${money(r.amount)} (due ${fmtDate(r.dueDate)})`).join('\n'),
            total: money(rows.reduce((s, r) => s + r.amount, 0))
        });
        if (sent) emails++;
    }
    return { emails, families: byFamily.size };
}

// ---------- instalment plans ----------

async function invoiceForPlan(feePaymentId: number) {
    const inv = await db.feePayment.findUnique({
        where: { id: feePaymentId },
        select: {
            id: true,
            invoiceId: true,
            dueDate: true,
            dueAmount: true,
            feeAmount: true,
            adjustedFeeAmount: true,
            status: true,
            directDebitInFlight: true,
            feeTemplate: { select: { invoiceName: true } },
            studentTermFee: {
                select: { student: { select: { id: true, akaalId: true, personalDetails: { select: { firstName: true, lastName: true } } } } }
            },
            instalments: { where: { status: { not: 'CANCELLED' } }, orderBy: [{ number: 'asc' }, { id: 'asc' }] }
        }
    });
    if (!inv) throw customError('Invoice not found', 'fail', 404, true);
    return inv;
}

function planView(inv: Awaited<ReturnType<typeof invoiceForPlan>>) {
    const processing = inv.instalments.filter((i) => i.status === 'PROCESSING').reduce((s, i) => s + i.amount, 0);
    const openTotal = inv.instalments.filter((i) => OPEN.includes(i.status)).reduce((s, i) => s + i.amount, 0);
    const st = inv.studentTermFee?.student;
    return {
        invoice: {
            id: inv.id,
            invoiceNumber: inv.invoiceId,
            invoiceName: inv.feeTemplate?.invoiceName ?? `Invoice #${inv.id}`,
            dueDate: inv.dueDate,
            amount: inv.adjustedFeeAmount ?? inv.feeAmount ?? null,
            balance: inv.dueAmount,
            status: inv.status,
            debitInProgress: inv.directDebitInFlight,
            studentId: st?.id ?? null,
            akaalId: st?.akaalId ?? null,
            studentName: st?.personalDetails ? `${st.personalDetails.firstName} ${st.personalDetails.lastName}`.trim() : null
        },
        instalments: inv.instalments.map((i) => ({ id: i.id, number: i.number, dueDate: i.dueDate, amount: i.amount, status: i.status, notes: i.notes })),
        /** What the open (not yet debited) instalments must add up to. */
        toSchedule: inv.dueAmount - processing,
        openTotal,
        matches: inv.instalments.length === 0 || openTotal === inv.dueAmount - processing
    };
}

export async function getPlan(feePaymentId: number) {
    return planView(await invoiceForPlan(feePaymentId));
}

/** Instalment summaries for every invoice of a student (Fee details shows "3 instalments" / "plan needs fixing"). */
export async function plansForStudent(studentId: number) {
    const invoices = await db.feePayment.findMany({
        where: { studentTermFee: { studentId }, instalments: { some: { status: { not: 'CANCELLED' } } } },
        select: { id: true }
    });
    return Promise.all(invoices.map((i) => getPlan(i.id)));
}

/**
 * Replaces the invoice's open instalments (Upcoming / Failed) with `items`. Paid and in-progress instalments are kept as
 * they are. The new items must add up to the balance still to schedule. Empty `items` cancels the open instalments.
 */
export async function savePlan(feePaymentId: number, items: Array<{ dueDate: string; amount: number; notes?: string | null }>, adminEmail: string) {
    const inv = await invoiceForPlan(feePaymentId);
    if (inv.directDebitInFlight && !inv.instalments.some((i) => i.status === 'PROCESSING')) {
        throw customError('A direct debit for the whole invoice is being processed. Edit the plan after it clears.', 'fail', 409, true);
    }
    const view = planView(inv);
    if (items.length) {
        for (const it of items) {
            if (!Number.isInteger(it.amount) || it.amount < 1) throw customError('Each instalment must be a whole dollar amount of at least $1.', 'fail', 400, true);
            if (Number.isNaN(Date.parse(it.dueDate))) throw customError('Each instalment needs a valid due date.', 'fail', 400, true);
        }
        const sum = items.reduce((s, it) => s + it.amount, 0);
        if (sum !== view.toSchedule) {
            throw customError(`The instalments add up to ${money(sum)}, but ${money(view.toSchedule)} is left to schedule on this invoice.`, 'fail', 400, true);
        }
    }
    // Number the whole plan 1..n by due date here (paid and in-progress instalments keep theirs in order), then write it
    // as one batch: a single transaction with no back-and-forth, so it stays quick even far from the database.
    const kept = inv.instalments.filter((i) => !OPEN.includes(i.status));
    const merged = [
        ...kept.map((i) => ({ kind: 'kept' as const, id: i.id, number: i.number, dueDate: i.dueDate })),
        ...items.map((it, idx) => ({ kind: 'new' as const, idx, dueDate: new Date(it.dueDate) }))
    ].sort((a, b) => +a.dueDate - +b.dueDate || (a.kind === 'kept' ? -1 : 1));
    const writes: Prisma.PrismaPromise<unknown>[] = [
        db.invoiceInstalment.updateMany({ where: { feePaymentId, status: { in: OPEN } }, data: { status: 'CANCELLED' } })
    ];
    const created: Prisma.InvoiceInstalmentCreateManyInput[] = [];
    merged.forEach((m, n) => {
        if (m.kind === 'kept') {
            if (m.number !== n + 1) writes.push(db.invoiceInstalment.update({ where: { id: m.id }, data: { number: n + 1 } }));
        } else {
            const it = items[m.idx];
            created.push({ feePaymentId, number: n + 1, dueDate: m.dueDate, amount: it.amount, notes: it.notes?.trim() || null, createdBy: adminEmail });
        }
    });
    if (created.length) writes.push(db.invoiceInstalment.createMany({ data: created }));
    await db.$transaction(writes);
    log(`plan saved for invoice ${feePaymentId} by ${adminEmail}: ${items.length} open instalment(s)`);
    return getPlan(feePaymentId);
}

// ---------- parent / student: read-only view ----------

/**
 * What a family sees on its Fees page (web + app): the instalment plans on its children's invoices, and every direct
 * debit taken (or tried) with its details. Read-only; works whether or not direct debit is currently set up.
 */
export async function familyDirectDebitActivity(userId: number) {
    const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!user) throw customError('Login not found', 'fail', 404, true);
    const students = await familyStudents(user.email);
    const ids = students.map((s) => s.id);
    const nameById = new Map(students.map((s) => [s.id, studentName(s)]));
    if (!ids.length) return { plans: [], history: [] };

    const [invoices, charges] = await Promise.all([
        db.feePayment.findMany({
            where: { studentTermFee: { studentId: { in: ids } }, instalments: { some: { status: { not: 'CANCELLED' } } } },
            orderBy: { dueDate: 'desc' },
            select: {
                id: true,
                invoiceId: true,
                dueDate: true,
                dueAmount: true,
                feeAmount: true,
                adjustedFeeAmount: true,
                status: true,
                feeTemplate: { select: { invoiceName: true } },
                studentTermFee: { select: { studentId: true } },
                instalments: { where: { status: { not: 'CANCELLED' } }, orderBy: [{ number: 'asc' }, { id: 'asc' }] }
            }
        }),
        db.directDebitCharge.findMany({
            where: { studentId: { in: ids } },
            orderBy: { createdAt: 'desc' },
            take: 100,
            include: { mandate: { select: { bankLast4: true } }, instalment: { select: { number: true } } }
        })
    ]);

    const chargeInvoices = await db.feePayment.findMany({
        where: { id: { in: [...new Set(charges.map((c) => c.feePaymentId))] } },
        select: {
            id: true,
            invoiceId: true,
            feeTemplate: { select: { invoiceName: true } },
            _count: { select: { instalments: { where: { status: { not: 'CANCELLED' } } } } }
        }
    });
    const invById = new Map(chargeInvoices.map((i) => [i.id, i]));

    return {
        plans: invoices.map((inv) => ({
            feePaymentId: inv.id,
            invoiceNumber: inv.invoiceId,
            invoiceName: inv.feeTemplate?.invoiceName ?? 'Invoice',
            studentId: inv.studentTermFee?.studentId ?? null,
            studentName: nameById.get(inv.studentTermFee?.studentId ?? -1) ?? 'Student',
            invoiceAmount: inv.adjustedFeeAmount ?? inv.feeAmount ?? null,
            balance: inv.dueAmount,
            paid: inv.status === PaymentStatus.PAID,
            instalments: inv.instalments.map((i) => ({
                number: i.number,
                dueDate: i.dueDate,
                amount: i.amount,
                status: i.status
            }))
        })),
        history: charges.map((c) => {
            const inv = invById.get(c.feePaymentId);
            return {
                id: c.id,
                startedAt: c.createdAt,
                updatedAt: c.updatedAt,
                studentId: c.studentId,
                studentName: nameById.get(c.studentId) ?? 'Student',
                feePaymentId: c.feePaymentId,
                invoiceNumber: inv?.invoiceId ?? null,
                invoiceName: inv?.feeTemplate?.invoiceName ?? 'Invoice',
                instalmentNumber: c.instalment?.number ?? null,
                instalmentCount: c.instalmentId ? inv?._count.instalments ?? null : null,
                amount: c.amount,
                bankLast4: c.mandate.bankLast4,
                /** PROCESSING / PAID / FAILED / DISPUTED */
                status: c.disputed ? 'DISPUTED' : c.status === 'SUCCEEDED' ? 'PAID' : c.status,
                failureMessage: c.status === 'FAILED' ? c.failureMessage : null
            };
        })
    };
}
