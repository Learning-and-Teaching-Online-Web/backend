"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const policy_controller_1 = require("../controllers/policy.controller");
const policyRoutes = (0, express_1.Router)();
policyRoutes.get('/', policy_controller_1.policyController.getPublicPolicies);
exports.default = policyRoutes;
