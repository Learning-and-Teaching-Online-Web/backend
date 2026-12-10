import { Router } from 'express';
import { policyController } from '../controllers/policy.controller';

const policyRoutes = Router();

policyRoutes.get('/', policyController.getPublicPolicies);

export default policyRoutes;
