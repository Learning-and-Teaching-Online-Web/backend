"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.policyController = void 0;
const advisorPolicy_1 = require("../services/advisorPolicy");
const systemConfig_service_1 = require("../services/systemConfig.service");
exports.policyController = {
    async getPublicPolicies(_req, res) {
        try {
            const { settings, sections, faqs, updated_at, version } = await (0, systemConfig_service_1.getPolicyMeta)();
            const snakeSettings = (0, systemConfig_service_1.toSnakePolicySettings)(settings);
            res.setHeader('Cache-Control', 'public, max-age=60');
            res.status(200).json({
                success: true,
                data: {
                    version,
                    updated_at: updated_at ? updated_at.toISOString() : null,
                    constants: {
                        ...snakeSettings,
                        tutor_share_percent: 100 - settings.platformFeePercent,
                    },
                    sections: (0, advisorPolicy_1.getAdvisorPolicyEntries)(settings, sections),
                    faqs: (0, advisorPolicy_1.getPolicyFaqs)(settings, faqs),
                },
            });
        }
        catch (error) {
            const message = error instanceof Error ? error.message : 'Không thể tải thông tin chính sách.';
            console.error('Error in getPublicPolicies:', error);
            res.status(500).json({ success: false, error: message });
        }
    },
};
