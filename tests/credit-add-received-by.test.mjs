import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { createLoader } from './helpers/load.mjs';

// Minimal stand-in for the Prisma calls made by "Add credit".
const db = {
    reset() {
        this.balance = 0;
        this.entries = [];
    },
    student: { update: async ({ data }) => ((db.balance += data.creditBalance.increment), { creditBalance: db.balance }) },
    studentCreditEntry: { create: async ({ data }) => (db.entries.push(data), { id: db.entries.length, ...data }) },
    $transaction: async (fn) => fn(db)
};
globalThis.__TEST_DB__ = db;
const load = createLoader(['service/credit.ledger.service/credit.ledger.service.ts']);
const { addStudentCredit } = await load('service/credit.ledger.service/credit.ledger.service.ts');

const base = { amount: 50, entryDate: '2026-12-04', note: 'Advance for Term 1' };
const actor = { userId: 1, email: 'office@school.example' };
beforeEach(() => db.reset());

describe('Add credit: four payment types and Received by (4 Dec 2026)', () => {
    for (const method of ['CASH', 'CREDIT_CARD', 'BANK_TRANSFER', 'OTHER']) {
        it(`accepts ${method}`, async () => {
            await addStudentCredit(5001, { ...base, paymentMethod: method }, actor);
            assert.equal(db.entries[0].paymentMethod, method);
            assert.equal(db.balance, 50);
        });
    }
    for (const method of ['ONLINE', 'SCHOOL', 'DISCOUNT', 'CREDIT_BALANCE', '']) {
        it(`refuses ${method || 'an empty type'} and changes nothing`, async () => {
            await assert.rejects(addStudentCredit(5001, { ...base, paymentMethod: method }, actor), /how the money was received/);
            assert.equal(db.entries.length, 0);
            assert.equal(db.balance, 0);
        });
    }
    it('saves Received by, trimmed', async () => {
        await addStudentCredit(5001, { ...base, paymentMethod: 'cash', receivedBy: '  Harpreet Kaur ' }, actor);
        assert.equal(db.entries[0].receivedBy, 'Harpreet Kaur');
        assert.equal(db.entries[0].paymentMethod, 'CASH');
    });
    it('Received by is optional: missing or blank is stored as empty', async () => {
        await addStudentCredit(5001, { ...base, paymentMethod: 'OTHER' }, actor);
        await addStudentCredit(5001, { ...base, paymentMethod: 'OTHER', receivedBy: '   ' }, actor);
        assert.equal(db.entries[0].receivedBy, null);
        assert.equal(db.entries[1].receivedBy, null);
    });
});
