import { Request, Response } from 'express';
import {
    acknowledgeCharge,
    cancelMandateForUser,
    createSetupSession,
    getMandateForStudent,
    getMandateForUser,
    listChargesNeedingAttention,
    directDebitStripeMode,
    setMandateStatusByAdmin
} from '../../service/directDebit.service/directDebit.service';
import { familyDirectDebitActivity, getPlan, listReadyToDebit, listRuns, plansForStudent, runSelected, savePlan, sendNotices } from '../../service/directDebit.service/directDebitRuns.service';
import {
    addFamilyAccess,
    describeSchedule,
    getDirectDebitSettings,
    listDirectDebitFamilies,
    listFamilyAccess,
    listRecentCharges,
    nextRunAt,
    removeFamilyAccess,
    searchFamilies,
    updateDirectDebitSettings
} from '../../service/directDebit.service/directDebitSettings.service';
import {
    listDirectDebitEmails,
    previewDirectDebitEmail,
    resetDirectDebitEmail,
    saveDirectDebitEmail,
    sendTestDirectDebitEmail
} from '../../service/directDebit.service/directDebitEmails.service';

// Parent / student login (the family login owns the mandate).
export const getMyDirectDebitHandler = async (req: Request, res: Response) => {
    res.status(200).json(await getMandateForUser(req.user!.id));
};
export const createDirectDebitSetupHandler = async (req: Request, res: Response) => {
    res.status(200).json(
        await createSetupSession(req.user!.id, req.body?.payExistingBalance === true, req.body?.returnTo === 'app' ? 'app' : 'web', req.body?.returnUrl)
    );
};
export const cancelMyDirectDebitHandler = async (req: Request, res: Response) => {
    res.status(200).json(await cancelMandateForUser(req.user!.id, req.user!.email));
};

// Admin
export const getStudentDirectDebitHandler = async (req: Request, res: Response) => {
    res.status(200).json(await getMandateForStudent(Number(req.params.studentId)));
};
export const adminMandateActionHandler = async (req: Request, res: Response) => {
    const updated = await setMandateStatusByAdmin(Number(req.params.mandateId), req.body.action, req.user!.email);
    res.status(200).json({ status: updated.status });
};
export const listDirectDebitAttentionHandler = async (_req: Request, res: Response) => {
    res.status(200).json(await listChargesNeedingAttention());
};
export const acknowledgeDirectDebitChargeHandler = async (req: Request, res: Response) => {
    await acknowledgeCharge(Number(req.params.chargeId), req.user!.email);
    res.status(200).json({ ok: true });
};

// Admin: Administration > Direct Debit
export const getDirectDebitSettingsHandler = async (_req: Request, res: Response) => {
    const settings = await getDirectDebitSettings();
    res.status(200).json({ ...settings, nextRunAt: nextRunAt(settings), schedule: describeSchedule(settings), stripe: directDebitStripeMode() });
};
export const updateDirectDebitSettingsHandler = async (req: Request, res: Response) => {
    const settings = await updateDirectDebitSettings(req.body, req.user!.email);
    res.status(200).json({ ...settings, nextRunAt: nextRunAt(settings), schedule: describeSchedule(settings), stripe: directDebitStripeMode() });
};
export const listDirectDebitFamiliesHandler = async (_req: Request, res: Response) => {
    res.status(200).json(await listDirectDebitFamilies());
};
export const listFamilyAccessHandler = async (_req: Request, res: Response) => {
    res.status(200).json(await listFamilyAccess());
};
export const addFamilyAccessHandler = async (req: Request, res: Response) => {
    res.status(200).json(await addFamilyAccess(req.body.email, req.user!.email));
};
export const removeFamilyAccessHandler = async (req: Request, res: Response) => {
    res.status(200).json(await removeFamilyAccess(Number(req.params.id)));
};
export const searchDirectDebitFamiliesHandler = async (req: Request, res: Response) => {
    res.status(200).json(await searchFamilies(String(req.query.search ?? '')));
};
export const listDirectDebitChargesHandler = async (_req: Request, res: Response) => {
    res.status(200).json(await listRecentCharges(100));
};

// Admin: Ready to debit / Runs / instalment plans
/** YYYY-MM-DD as midnight in the process timezone (school time on the server). */
const localDay = (ymd: string) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d);
};
export const listReadyToDebitHandler = async (req: Request, res: Response) => {
    const q = req.query as { dueBy?: string; termId?: string; search?: string };
    res.status(200).json(await listReadyToDebit({ dueBy: q.dueBy ? localDay(q.dueBy) : undefined, termId: q.termId ? Number(q.termId) : undefined, search: q.search }));
};
export const runSelectedHandler = async (req: Request, res: Response) => {
    res.status(200).json(await runSelected(req.body.keys, req.user!.email));
};
export const sendNoticesHandler = async (req: Request, res: Response) => {
    res.status(200).json(await sendNotices(req.body.keys));
};
export const listRunsHandler = async (_req: Request, res: Response) => {
    res.status(200).json(await listRuns(30));
};
export const getPlanHandler = async (req: Request, res: Response) => {
    res.status(200).json(await getPlan(Number(req.params.feePaymentId)));
};
export const savePlanHandler = async (req: Request, res: Response) => {
    res.status(200).json(await savePlan(Number(req.params.feePaymentId), req.body.instalments, req.user!.email));
};
export const studentPlansHandler = async (req: Request, res: Response) => {
    res.status(200).json(await plansForStudent(Number(req.params.studentId)));
};

// Admin: Administration > Direct Debit > Emails
export const listDirectDebitEmailsHandler = async (_req: Request, res: Response) => {
    res.status(200).json(await listDirectDebitEmails());
};
export const saveDirectDebitEmailHandler = async (req: Request, res: Response) => {
    res.status(200).json(await saveDirectDebitEmail(req.params.key, req.body, req.user!.email));
};
export const resetDirectDebitEmailHandler = async (req: Request, res: Response) => {
    res.status(200).json(await resetDirectDebitEmail(req.params.key));
};
export const previewDirectDebitEmailHandler = async (req: Request, res: Response) => {
    res.status(200).json(previewDirectDebitEmail(req.params.key, req.body ?? undefined));
};
export const sendTestDirectDebitEmailHandler = async (req: Request, res: Response) => {
    res.status(200).json(await sendTestDirectDebitEmail(req.params.key, req.user!.email, req.body ?? undefined));
};

/** Parent/student: instalment plans + direct debit history for the family (read-only). */
export const getMyDirectDebitActivityHandler = async (req: Request, res: Response) => {
    res.status(200).json(await familyDirectDebitActivity(req.user!.id));
};
