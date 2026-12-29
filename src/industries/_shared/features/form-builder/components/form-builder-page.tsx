"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeftIcon,
  FloppyDiskIcon,
  CircleNotchIcon,
  ArrowSquareOutIcon,
  ToggleLeftIcon,
  ToggleRightIcon,
  EyeIcon,
  EyeSlashIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import type { FormConfig, FormStep, FormField, FormBranding } from "@/types/database";
import { useFormBuilder } from "../hooks/use-form-builder";
import { StepEditor } from "./step-editor";
import { BrandingEditor } from "./branding-editor";
import { AttributionEditor } from "./attribution-editor";
import { AutoresponderEditor } from "./autoresponder-editor";
import { SmsAutoresponderEditor } from "./sms-autoresponder-editor";
import { PipelineRoutingEditor } from "./pipeline-routing-editor";
import { ListRoutingEditor } from "./list-routing-editor";
import { BranchRoutingEditor } from "./branch-routing-editor";
import { SubmissionsTab } from "./submissions-tab";
import { slugify } from "../lib/validation";
import { DEFAULT_DIAL_CODE } from "@/lib/country-codes";
import { StatusDot } from "@/components/ui/status-dot";

interface FormBuilderPageProps {
  formConfig: FormConfig;
  tenantSlug: string;
  industryId?: string | null;
  /** True when the tenant has SMS switched on; the Confirmation SMS tab only shows then. */
  smsEnabled?: boolean;
  /** `?tab=` from the address. A missing or unknown value opens the first tab. */
  initialTab?: string;
}

const EDITOR_TABS = ["steps", "branding", "attribution", "routing", "autoresponder", "sms-autoresponder", "submissions"];

function LivePreview({ steps, branding, currentStep }: { steps: FormStep[]; branding: FormBranding; currentStep: number }) {
  const step = steps[currentStep] || steps[0];
  if (!step) return null;

  const primaryColor = branding.primary_color || "#6366f1";

  return (
    <div className="rounded-xl border bg-white shadow-sm overflow-hidden h-fit">
      {/* Form header */}
      <div className="px-5 py-4" style={{ background: primaryColor }}>
        {branding.logo_url && (
          <img src={branding.logo_url} alt="" className="h-8 mb-2 object-contain" />
        )}
        <h3 className="text-white font-bold text-sm">{branding.title || "Untitled Form"}</h3>
        {branding.subtitle && (
          <p className="text-white/70 text-xs mt-0.5">{branding.subtitle}</p>
        )}
      </div>

      {/* Step progress */}
      {steps.length > 1 && (
        <div className="flex gap-1 px-5 pt-3">
          {steps.map((_, i) => (
            <div
              key={i}
              className="h-1 flex-1 rounded-full"
              style={{ background: i <= currentStep ? primaryColor : "#e5e7eb" }}
            />
          ))}
        </div>
      )}

      {/* Fields */}
      <div className="px-5 py-4 space-y-3">
        {steps.length > 1 && (
          <p className="text-xs font-medium text-gray-500">{step.title}</p>
        )}
        {step.fields.map((field, i) => (
          <PreviewField key={i} field={field} branding={branding} stepFields={step.fields} />
        ))}
      </div>

      {/* Submit button */}
      <div className="px-5 pb-5">
        <div
          className="w-full text-center py-2.5 rounded-lg text-white text-sm font-semibold"
          style={{ background: branding.button_color || primaryColor }}
        >
          {steps.length > 1 && currentStep < steps.length - 1
            ? "Next"
            : branding.button_text || "Submit"}
        </div>
      </div>
    </div>
  );
}

function PreviewField({
  field,
  branding,
  stepFields = [],
}: {
  field: FormField;
  branding: FormBranding;
  stepFields?: FormField[];
}) {
  const hideLabels = branding.hide_labels ?? false;

  if (field.type === "checkbox") {
    return (
      <label className="flex items-start gap-2 text-xs text-gray-600">
        <input type="checkbox" className="mt-0.5 rounded" disabled />
        <span>{field.label} {field.required && <span className="text-red-500">*</span>}</span>
      </label>
    );
  }

  if (field.type === "textarea") {
    return (
      <div>
        {!hideLabels && (
          <p className="text-xs font-medium text-gray-700 mb-1">
            {field.label} {field.required && <span className="text-red-500">*</span>}
          </p>
        )}
        <div className="h-16 rounded-md border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs text-gray-400">
          {field.placeholder || ""}
        </div>
      </div>
    );
  }

  if (field.type === "select" || field.type === "radio") {
    return (
      <div>
        {!hideLabels && (
          <p className="text-xs font-medium text-gray-700 mb-1">
            {field.label} {field.required && <span className="text-red-500">*</span>}
          </p>
        )}
        <div className="h-8 rounded-md border border-gray-200 bg-gray-50 px-2.5 flex items-center justify-between text-xs text-gray-400">
          <span>{field.placeholder || "Select..."}</span>
          <span>▾</span>
        </div>
      </div>
    );
  }

  if (field.type === "tel") {
    // Mirror public-form.tsx: when the phone is linked to a separate Country
    // select whose options carry dial codes (legacy forms), its dial code is
    // driven by that field and shown read-only — not as a second picker.
    const linkedField = field.country_field
      ? stepFields.find((f) => f.name === field.country_field)
      : undefined;
    const isLinked = Boolean(linkedField?.options?.some((o) => o.dial_code));
    const dialCode =
      (isLinked ? linkedField?.options?.find((o) => o.dial_code)?.dial_code : undefined) ||
      DEFAULT_DIAL_CODE;

    return (
      <div>
        {!hideLabels && (
          <p className="text-xs font-medium text-gray-700 mb-1">
            {field.label} {field.required && <span className="text-red-500">*</span>}
          </p>
        )}
        <div className="flex h-8 rounded-md border border-gray-200 bg-gray-50 overflow-hidden">
          <span className="flex items-center px-2.5 text-xs text-gray-500 border-r border-gray-200 bg-gray-100">
            {dialCode}
            {!isLinked && " ▾"}
          </span>
          <span className="flex items-center px-2.5 text-xs text-gray-400">
            {field.placeholder || "98XXXXXXXX"}
          </span>
        </div>
      </div>
    );
  }

  if (field.type === "file") {
    return (
      <div>
        {!hideLabels && (
          <p className="text-xs font-medium text-gray-700 mb-1">
            {field.label} {field.required && <span className="text-red-500">*</span>}
          </p>
        )}
        <div className="h-8 rounded-md border border-dashed border-gray-300 bg-gray-50 flex items-center justify-center text-xs text-gray-400">
          Click to upload
        </div>
      </div>
    );
  }

  return (
    <div>
      {!hideLabels && (
        <p className="text-xs font-medium text-gray-700 mb-1">
          {field.label} {field.required && <span className="text-red-500">*</span>}
        </p>
      )}
      <div className="h-8 rounded-md border border-gray-200 bg-gray-50 px-2.5 flex items-center text-xs text-gray-400">
        {field.placeholder || ""}
      </div>
    </div>
  );
}

export function FormBuilderPage({ formConfig, tenantSlug, industryId, smsEnabled = false, initialTab }: FormBuilderPageProps) {
  const router = useRouter();
  const { state, dispatch, save } = useFormBuilder(formConfig);
  const [slugEditing, setSlugEditing] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [previewStep, setPreviewStep] = useState(0);
  const [activeTab, setActiveTab] = useState(() =>
    initialTab && EDITOR_TABS.includes(initialTab) && (initialTab !== "sms-autoresponder" || smsEnabled) ? initialTab : "steps"
  );
  const [submissionCount, setSubmissionCount] = useState<number | null>(null);

  const publicFormUrl = `${typeof window !== "undefined" ? window.location.origin : ""}/form/${tenantSlug}/${state.slug}`;

  return (
    <div className="flex flex-col h-full">
      {/* Top bar */}
      <div className="flex items-center gap-3 mb-6 flex-wrap">
        <Button variant="ghost" size="sm" onClick={() => router.back()}>
          <ArrowLeftIcon className="h-4 w-4 mr-1" />
          Forms
        </Button>

        <div className="flex-1 min-w-0">
          <Input
            value={state.name}
            onChange={(e) => {
              dispatch({ type: "SET_NAME", payload: e.target.value });
              if (!slugEditing) {
                dispatch({ type: "SET_SLUG", payload: slugify(e.target.value) });
              }
            }}
            className="text-lg font-semibold h-9 border-0 shadow-none px-0 focus-visible:ring-0 bg-transparent"
            placeholder="Form name"
          />
          <div className="flex items-center gap-1 text-xs text-muted-foreground mt-0.5">
            <span>/form/{tenantSlug}/</span>
            {slugEditing ? (
              <Input
                value={state.slug}
                onChange={(e) => dispatch({ type: "SET_SLUG", payload: slugify(e.target.value) || e.target.value })}
                onBlur={() => setSlugEditing(false)}
                className="h-5 text-xs px-1 w-36 inline-flex border-b border-t-0 border-l-0 border-r-0 rounded-none focus-visible:ring-0"
                autoFocus
              />
            ) : (
              <button
                className="underline underline-offset-2 hover:text-foreground"
                onClick={() => setSlugEditing(true)}
                title="Edit slug"
              >
                {state.slug}
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Active toggle */}
          <button
            className="flex items-center gap-1.5 text-sm"
            onClick={() => dispatch({ type: "TOGGLE_ACTIVE" })}
            title={state.isActive ? "Deactivate form" : "Activate form"}
          >
            {state.isActive ? (
              <>
                <ToggleRightIcon className="h-5 w-5 text-green-500" />
                <StatusDot tone="success">Active</StatusDot>
              </>
            ) : (
              <>
                <ToggleLeftIcon className="h-5 w-5 text-muted-foreground" />
                <StatusDot tone="neutral">Inactive</StatusDot>
              </>
            )}
          </button>

          {/* Toggle preview */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowPreview(!showPreview)}
          >
            {showPreview ? <EyeSlashIcon className="h-4 w-4 mr-1" /> : <EyeIcon className="h-4 w-4 mr-1" />}
            {showPreview ? "Hide preview" : "Preview"}
          </Button>

          {/* View live */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => window.open(publicFormUrl, "_blank")}
          >
            <ArrowSquareOutIcon className="h-4 w-4 mr-1" />
            Open live
          </Button>

          {/* Save */}
          <Button
            size="sm"
            onClick={save}
            disabled={state.saving || !state.isDirty}
          >
            {state.saving ? (
              <CircleNotchIcon className="h-4 w-4 animate-spin mr-1" />
            ) : (
              <FloppyDiskIcon className="h-4 w-4 mr-1" />
            )}
            {state.isDirty ? "Save" : "Saved"}
          </Button>
        </div>
      </div>

      {/* Main content — split layout */}
      <div className={`flex gap-6 flex-1 min-h-0 ${showPreview ? "" : ""}`}>
        {/* Editor panel */}
        <div className={`${showPreview ? "flex-1 min-w-0" : "w-full"} overflow-y-auto`}>
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList variant="section" className="mb-4">
              <TabsTrigger value="steps">
                Steps & Fields
                <Badge variant="secondary" className="ml-1.5 rounded-full text-xs">{state.steps.length}</Badge>
              </TabsTrigger>
              <TabsTrigger value="branding">Branding</TabsTrigger>
              <TabsTrigger value="attribution">Attribution</TabsTrigger>
              <TabsTrigger value="routing">Routing</TabsTrigger>
              <TabsTrigger value="autoresponder">Confirmation Email</TabsTrigger>
              {smsEnabled && <TabsTrigger value="sms-autoresponder">Confirmation SMS</TabsTrigger>}
              <TabsTrigger value="submissions">
                Submissions
                {submissionCount !== null && (
                  <Badge variant="secondary" className="ml-1.5 rounded-full text-xs">{submissionCount}</Badge>
                )}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="steps" className="space-y-3">
              {state.steps.map((step, stepIndex) => (
                <StepEditor
                  key={stepIndex}
                  step={step}
                  stepIndex={stepIndex}
                  totalSteps={state.steps.length}
                  dispatch={dispatch}
                  industryId={industryId}
                />
              ))}
            </TabsContent>

            <TabsContent value="branding">
              <BrandingEditor
                branding={state.branding}
                redirectUrl={state.redirectUrl}
                dispatch={dispatch}
              />
            </TabsContent>

            <TabsContent value="attribution">
              <AttributionEditor
                attribution={state.attribution}
                dispatch={dispatch}
              />
            </TabsContent>

            <TabsContent value="routing">
              <div className="space-y-4">
                <PipelineRoutingEditor
                  targetPipelineId={state.targetPipelineId}
                  dispatch={dispatch}
                />
                <ListRoutingEditor
                  attribution={state.attribution}
                  dispatch={dispatch}
                />
                <BranchRoutingEditor
                  attribution={state.attribution}
                  dispatch={dispatch}
                />
              </div>
            </TabsContent>

            <TabsContent value="autoresponder">
              <AutoresponderEditor
                autoresponder={state.autoresponder}
                steps={state.steps}
                dispatch={dispatch}
              />
            </TabsContent>

            {smsEnabled && (
              <TabsContent value="sms-autoresponder">
                <SmsAutoresponderEditor
                  autoresponder={state.autoresponder}
                  steps={state.steps}
                  dispatch={dispatch}
                />
              </TabsContent>
            )}

            <TabsContent value="submissions">
              <SubmissionsTab
                formConfigId={formConfig.id}
                active={activeTab === "submissions"}
                onTotalChange={setSubmissionCount}
              />
            </TabsContent>
          </Tabs>
        </div>

        {/* Live preview panel */}
        {showPreview && (
          <div className="w-[320px] shrink-0 overflow-y-auto sticky top-0">
            <div className="flex items-center justify-between mb-3">
              <p className="text-[14px] font-medium leading-5 text-black/[.63]">Live preview</p>
              {state.steps.length > 1 && (
                <div className="flex items-center gap-1">
                  {state.steps.map((_, i) => (
                    <button
                      key={i}
                      className={`w-6 h-6 rounded text-xs font-bold ${
                        previewStep === i
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:bg-muted/80"
                      }`}
                      onClick={() => setPreviewStep(i)}
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <LivePreview
              steps={state.steps}
              branding={state.branding}
              currentStep={Math.min(previewStep, state.steps.length - 1)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
