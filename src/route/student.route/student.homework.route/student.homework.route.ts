import express from 'express';
import { protectRoute } from '../../../middleware/protectRoutes';
import { restrict } from '../../../middleware/restrict';

import validate from '../../../middleware/validateResource';
import { fetchStudentHomeworkSchema, fetchStudentReportSchema } from '../../../schema/student.dto/student.dashboard.dto/student.homework.dto/student.homework.dto';
import { fetchStudentClassReportHandler, fetchStudentHomeworkHandler, fetchStudentReportHandler } from '../../../controller/student.controller/student.dashboard.controller/student.homework.controller/student.homework.controller';
import { asyncErrorHandler } from '../../../utils/asyncErrorHandler';

const studentHomeworkRoute = express.Router();
studentHomeworkRoute.route('/fetch-student-homework/:studentId/:termSubjectLevelId/:sectionId')
    .get(validate(fetchStudentHomeworkSchema), protectRoute, restrict('ADMIN', 'STUDENT', 'PARENT'), asyncErrorHandler(fetchStudentHomeworkHandler));
// Class report (one class, rows built on the server by school day). Used by the web Student Report.
studentHomeworkRoute.route('/fetch-student-class-report/:studentId/:termSubjectLevelId/:sectionId')
    .get(validate(fetchStudentHomeworkSchema), protectRoute, restrict('ADMIN', 'STUDENT', 'PARENT'), asyncErrorHandler(fetchStudentClassReportHandler));
studentHomeworkRoute.route('/fetch-student-report/:studentId')
    .get(validate(fetchStudentReportSchema), protectRoute, restrict('ADMIN', 'STUDENT', 'PARENT'), asyncErrorHandler(fetchStudentReportHandler));

    export default studentHomeworkRoute;
