import express from 'express';

import validate from '../../../../middleware/validateResource';
import { asyncErrorHandler } from '../../../../utils/asyncErrorHandler';
import {
    assignClassToTeacherHandler,
    assignSubjectToApprovedTeacherHandler,
    deleteClassForTeacherHandler,
    deleteTeacherSubjectHandler,
    findAllAssignedClassesForTeachersHandler,
    findAllAssignedClassesHandler,
    getClassRecordsForAdminHandler,
    addClassRecordItemHandler,
    findAllSubjectsToAssignTeacherHandler,
    findAllTeachersHandler,
    setTeachingStatusHandler,
    listClassRecordEditsHandler,
    findCurrentTermToAssignClassHandler,
    findSubjectsAssignedToApprovedTeacherHandler,
    findTeacherByIdHandler,
    searchTeachersHandler
} from '../../../../controller/admin.controller/admin.teacher.controller/admin.teacher.controller';
import {
    assignClassToTeacherSchema,
    assignSubjectToApprovedTeacherSchema,
    createTeacherLoginSchema,
    deleteClassToTeacherSchema,
    deleteSubjectToApprovedTeacherSchema,
    findUniqueTeacherSchema,
    searchTeachersSchema,
    setTeachingStatusSchema
} from '../../../../schema/admin.dto/admin.teacher.dto/admin.teacher.dto';
import { createTeacherLoginHandler, getTeacherAccountStatusHandler, sendTeacherPasswordResetHandler } from '../../../../controller/admin.controller/admin.teacher.controller/admin.teacher.account.controller';
import { restrict } from '../../../../middleware/restrict';
import { protectRoute } from '../../../../middleware/protectRoutes';

const adminTeacherRoute = express.Router();
//find all teachers
adminTeacherRoute.route('/get-all-teachers').get(protectRoute, restrict('ADMIN'),asyncErrorHandler(findAllTeachersHandler));
adminTeacherRoute.route('/teaching-status/:id').patch(validate(setTeachingStatusSchema), protectRoute, restrict('ADMIN'), asyncErrorHandler(setTeachingStatusHandler));
adminTeacherRoute.route('/class-record-edits/:kind/:recordId').get(protectRoute, restrict('ADMIN'), asyncErrorHandler(listClassRecordEditsHandler));
adminTeacherRoute.route('/search-teachers').get(validate(searchTeachersSchema),protectRoute, restrict('ADMIN'), asyncErrorHandler(searchTeachersHandler));
/* login-account status of a teacher (ADMIN only) and the password-reset email action (ADMIN only) */
adminTeacherRoute.route('/account-status/:id').get(validate(findUniqueTeacherSchema), protectRoute, restrict('ADMIN'), asyncErrorHandler(getTeacherAccountStatusHandler));
adminTeacherRoute.route('/create-login/:id').post(validate(createTeacherLoginSchema), protectRoute, restrict('ADMIN'), asyncErrorHandler(createTeacherLoginHandler));
adminTeacherRoute.route('/send-password-reset/:id').post(validate(findUniqueTeacherSchema), protectRoute, restrict('ADMIN'), asyncErrorHandler(sendTeacherPasswordResetHandler));
/* find unique teacher by id*/
adminTeacherRoute.route('/teacher-detail/:id').get(validate(findUniqueTeacherSchema), protectRoute, restrict('ADMIN'),asyncErrorHandler(findTeacherByIdHandler));
/* find  subjects to assign */
adminTeacherRoute.route('/find-all-subjects-to-assign').get(protectRoute, restrict('ADMIN'),asyncErrorHandler(findAllSubjectsToAssignTeacherHandler));
/*Assign a subject to teacher*/
adminTeacherRoute.route('/assign-subject-to-teacher/:teacherId').post(validate(assignSubjectToApprovedTeacherSchema),protectRoute, restrict('ADMIN'), asyncErrorHandler(assignSubjectToApprovedTeacherHandler));
/*find subject assigned teacher*/
adminTeacherRoute.route('/find-assigned-subjects-to-teacher/:id').get(validate(findUniqueTeacherSchema),protectRoute, restrict('ADMIN'), asyncErrorHandler(findSubjectsAssignedToApprovedTeacherHandler));
// find current term for assign classes to active teacher
adminTeacherRoute.route('/find-current-term-to-assign-class-to-teacher').get(protectRoute, restrict('ADMIN','TEACHER'),asyncErrorHandler(findCurrentTermToAssignClassHandler));
/****** * assign class to teacher*****/
adminTeacherRoute.route('/assign-class-to-teacher/:teacherId/:termId').post(validate(assignClassToTeacherSchema),protectRoute, restrict('ADMIN'), asyncErrorHandler(assignClassToTeacherHandler));
/*get all classes for teacher*/
adminTeacherRoute.route('/find-assigned-classes-for-teacher/:id').get(validate(findUniqueTeacherSchema),protectRoute, restrict('ADMIN'), asyncErrorHandler(findAllAssignedClassesForTeachersHandler));
/*delete subjects for teachers*/
adminTeacherRoute.route('/delete-subject-for-teacher/:teacherId').delete(validate(deleteSubjectToApprovedTeacherSchema),protectRoute, restrict('ADMIN'), asyncErrorHandler(deleteTeacherSubjectHandler));
/*delete classes for teachers*/
adminTeacherRoute.route('/delete-class-for-teacher/:teacherId/:termId').delete(validate(deleteClassToTeacherSchema),protectRoute, restrict('ADMIN'), asyncErrorHandler(deleteClassForTeacherHandler));
adminTeacherRoute.route('/get-all-classes-for-teachers').get(protectRoute, restrict('ADMIN'),asyncErrorHandler(findAllAssignedClassesHandler));
adminTeacherRoute.route('/class-records').get(protectRoute, restrict('ADMIN'), asyncErrorHandler(getClassRecordsForAdminHandler));
// Admin adds missing classwork or homework for a past class day (saved under the class teacher, no notification).
adminTeacherRoute.route('/class-records/add').post(protectRoute, restrict('ADMIN'), asyncErrorHandler(addClassRecordItemHandler));

export default adminTeacherRoute;
