import { Router } from 'express';
import { confirm2fa, setup2fa } from '../controllers/staff2fa.js';
import { challengeVerify, requireStaffEnrolment } from '../controllers/staffAuth.js';

const router = Router();

// Enrolment accepts the /login setup token (multi mode) or a staff session (single mode).
router.post('/setup', requireStaffEnrolment(), setup2fa);
router.post('/confirm', requireStaffEnrolment(), confirm2fa);
// The challenge token from /login is the credential here; success issues the staff session.
router.post('/challenge-verify', challengeVerify);

export default router;
