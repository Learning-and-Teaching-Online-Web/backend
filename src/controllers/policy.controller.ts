import { Request, Response } from 'express';
import { getAdvisorPolicyEntries, getPolicyFaqs } from '../services/advisorPolicy';
import { getPolicyMeta, toSnakePolicySettings } from '../services/systemConfig.service';

export const policyController = {
  async getPublicPolicies(_req: Request, res: Response): Promise<void> {
    try {
      const { settings, sections, faqs, updated_at, version } = await getPolicyMeta();
      const snakeSettings = toSnakePolicySettings(settings);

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
          sections: getAdvisorPolicyEntries(settings, sections),
          faqs: getPolicyFaqs(settings, faqs),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không thể tải thông tin chính sách.';
      console.error('Error in getPublicPolicies:', error);
      res.status(500).json({ success: false, error: message });
    }
  },
};
