import { FEATURES, INDUSTRIES } from "../_registry";
import type { IndustryManifest } from "../_types";
import { checkInMeta } from "../_shared/features/check-in/meta";
import { formBuilderMeta } from "../_shared/features/form-builder/meta";
import { contactsMeta } from "./features/contacts/meta";
import { emailMeta } from "../_shared/features/email/meta";
import { insightsMeta } from "../_shared/features/insights/meta";
import { campaignsMeta } from "./features/campaigns/meta";
import { applicationTrackingMeta } from "./features/application-tracking/meta";
import { leadListsMeta } from "../_shared/features/lead-lists/meta";
import { classesMeta } from "./features/classes/meta";
import { leadImportMeta } from "./features/lead-import/meta";
import { affiliatesMeta } from "./features/affiliates/meta";
import { applicantDocumentsMeta } from "./features/applicant-documents/meta";
import { archivedLookupMeta } from "./features/archived-lookup/meta";
import { smsMeta } from "../_shared/features/sms/meta";
import { emailCampaignsMeta } from "../_shared/features/email-campaigns/meta";
import { outreachMeta } from "../_shared/features/outreach/meta";
import { studentRecordMeta } from "./features/student-record/meta";
import { teamPerformanceMeta } from "./features/team-performance/meta";
import { pulseMeta } from "./features/pulse/meta";
import { processesMeta } from "./features/processes/meta";
import { eduHomeMeta } from "./features/home/meta";
import { savedLeadFiltersMeta } from "./features/saved-lead-filters/meta";
import { emailTemplatesMeta } from "./features/email-templates/meta";
import { aiConfig } from "./ai/agent";

export const manifest: IndustryManifest = {
  id: INDUSTRIES.EDUCATION_CONSULTANCY,
  features: [
    { meta: emailTemplatesMeta },
    { meta: insightsMeta },
    { meta: checkInMeta },
    { meta: formBuilderMeta },
    { meta: contactsMeta },
    { meta: emailMeta },
    { meta: campaignsMeta },
    { meta: applicationTrackingMeta },
    { meta: leadListsMeta },
    { meta: classesMeta },
    { meta: leadImportMeta },
    { meta: teamPerformanceMeta },
    { meta: pulseMeta },
    { meta: processesMeta },
    { meta: eduHomeMeta },
    { meta: affiliatesMeta },
    { meta: applicantDocumentsMeta },
    { meta: archivedLookupMeta },
    { meta: smsMeta },
    { meta: emailCampaignsMeta },
    { meta: outreachMeta },
    { meta: studentRecordMeta },
    { meta: savedLeadFiltersMeta },
  ],
  sidebar: [
    // Intelligence section
    { featureId: FEATURES.PULSE, href: "/pulse", label: "Pulse", icon: "Activity", minRoles: ["owner", "admin"] },
    { featureId: FEATURES.PROCESSES, href: "/processes", label: "Processes", icon: "Network", minRoles: ["owner", "admin"] },
    { featureId: FEATURES.INSIGHTS, href: "/insights/dashboards", label: "Dashboards", icon: "LayoutDashboard" },
    // Operations section
    { featureId: FEATURES.APPLICATION_TRACKING, href: "/applications", label: "Uni applications", icon: "GraduationCap" },
    { featureId: FEATURES.CLASSES, href: "/classes", label: "Classes", icon: "BookOpen" },
    { featureId: FEATURES.CHECK_IN, href: "/check-in", label: "Check-In", icon: "UserCheck", allowedPositions: ["lead-executive", "branch-manager"] },
    // Marketing section
    { featureId: FEATURES.FORM_BUILDER, href: "/forms", label: "Forms", icon: "FileText" },
    { featureId: FEATURES.CAMPAIGNS, href: "/campaigns", label: "Contests", icon: "Megaphone", minRoles: ["owner", "admin"] },
    { featureId: FEATURES.SMS, href: "/sms", label: "SMS", icon: "MessageSquare", minRoles: ["owner", "admin"], entitlement: "sms_enabled" },
    { featureId: FEATURES.EMAIL_CAMPAIGNS, href: "/email-campaigns", label: "Email Campaigns", icon: "Mail", minRoles: ["owner", "admin"] },
    { featureId: FEATURES.OUTREACH, href: "/outreach", label: "Outreach", icon: "Send" },
  ],
  ai: aiConfig,
};
