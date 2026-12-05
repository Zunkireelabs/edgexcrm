"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Tenant, FormConfig, FormStep, FormField } from "@/types/database";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EntitySelectField } from "@/components/form/entity-select-field";
import { Combobox } from "@/components/ui/combobox";
import {
  isValidPhoneForCountry,
  parseStoredPhone,
  formatPhoneForStorage,
  normalizePhoneForStorage,
} from "@/lib/phone-utils";
import { COUNTRY_CODES, DEFAULT_DIAL_CODE } from "@/lib/country-codes";
import { getInitialFormData } from "@/lib/form-defaults";
import {
  CheckCircleIcon,
  CircleNotchIcon,
  CaretRightIcon,
  CaretLeftIcon,
  CaretDownIcon,
} from "@/components/icons";
import { toast } from "sonner";

function toTitleCase(str: string): string {
  return str.replace(/\b\w/g, (c) => c.toUpperCase());
}

const phoneCodeMap: Record<string, string> = {};
for (const cc of COUNTRY_CODES) {
  phoneCodeMap[cc.value] = cc.dialCode;
}

function findPhoneCountryValue(dialCode: string): string {
  return COUNTRY_CODES.find((cc) => cc.dialCode === dialCode)?.value || "nepal";
}

const PHONE_COUNTRY_OPTIONS = COUNTRY_CODES.map((cc) => ({
  value: cc.value,
  label: `${cc.dialCode} ${cc.label}`,
}));

interface PublicFormProps {
  tenant: Tenant;
  formConfig: FormConfig;
}

export function PublicForm({ tenant, formConfig }: PublicFormProps) {
  const [currentStep, setCurrentStep] = useState(0);
  // Start from real defaults (e.g. a country select whose placeholder names
  // "Nepal (NP)" really holds Nepal) so what looks selected is what gets submitted.
  const [formData, setFormData] = useState<Record<string, string | boolean | number | string[]>>(
    () => getInitialFormData(formConfig.steps || [])
  );
  const [fileData, setFileData] = useState<Record<string, File>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [leadId, setLeadId] = useState<string | null>(null);
  const [sessionId] = useState(
    () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  );

  // Read URL query params client-side (keeps page statically generated)
  const [bg] = useState<string | undefined>(() => {
    if (typeof window === "undefined") return undefined;
    return new URLSearchParams(window.location.search).get("bg") ?? undefined;
  });
  const [compact] = useState(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("compact") === "1";
  });

  // UTM params for lead attribution (education_consultancy only)
  const isEducation = tenant.industry_id === "education_consultancy";
  const [utmSource] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("utm_source");
  });
  const [utmMedium] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("utm_medium");
  });
  const [utmCampaign] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("utm_campaign");
  });
  const [formSource] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("form_source");
  });
  const [refCode] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("ref_code");
  });

  // Remembers the picked country for a phone field while its number box is
  // still empty — formData can't encode "dial code, no digits yet", so the
  // choice would otherwise be silently dropped on the next render (same
  // problem the dashboard's <PhoneInput> solves the same way).
  const [phoneCountryOverride, setPhoneCountryOverride] = useState<Record<string, string>>({});

  const steps: FormStep[] = formConfig.steps || [];
  const branding = formConfig.branding || {};
  const primaryColor = branding.primary_color || tenant.primary_color;
  const hideLabels = branding.hide_labels === true;
  const buttonText = branding.button_text || "Submit Application";

  const isLastStep = currentStep === steps.length - 1;
  const fieldBg = hideLabels ? "bg-[#F9FAFB]" : "bg-white";
  const compactInput = hideLabels
    ? compact
      ? `!h-8 rounded-[10px] text-[12px] px-3 py-1 ${fieldBg}`
      : `!h-10 rounded-[10px] text-[13px] px-4 py-2 ${fieldBg}`
    : "bg-white";
  const compactSelect = hideLabels
    ? compact
      ? `!h-8 rounded-[10px] text-[12px] px-3 ${fieldBg}`
      : `!h-10 rounded-[10px] text-[13px] px-4 ${fieldBg}`
    : "bg-white";

  // Check field visibility based on conditional logic
  const isFieldVisible = useCallback(
    (field: FormField) => {
      if (!field.conditional) return true;
      const depValue = formData[field.conditional.field];
      return field.conditional.values.includes(String(depValue));
    },
    [formData]
  );

  function validateStep(): boolean {
    const step = steps[currentStep];
    if (!step) return true;
    const newErrors: Record<string, string> = {};

    for (const field of step.fields) {
      if (!isFieldVisible(field)) continue;

      const value = formData[field.name];

      if (field.type === "file") {
        if (field.required && !fileData[field.name]) {
          newErrors[field.name] = `${field.label} is required`;
        }
        continue;
      }

      if (field.type === "checkbox") {
        if (field.options && field.options.length > 0) {
          const selected = Array.isArray(value) ? value : [];
          if (field.required && selected.length === 0) {
            newErrors[field.name] = `${field.label} is required`;
          }
        } else if (field.required && !value) {
          newErrors[field.name] = `${field.label} is required`;
        }
        continue;
      }

      if (field.type === "number") {
        if (field.required && (value === undefined || value === "")) {
          newErrors[field.name] = `${field.label} is required`;
        } else if (value !== undefined && value !== "") {
          const num = Number(value);
          if (isNaN(num)) {
            newErrors[field.name] = "Must be a valid number";
          } else if (field.validation?.min !== undefined && num < field.validation.min) {
            newErrors[field.name] = `Minimum value is ${field.validation.min}`;
          } else if (field.validation?.max !== undefined && num > field.validation.max) {
            newErrors[field.name] = `Maximum value is ${field.validation.max}`;
          }
        }
        continue;
      }

      if (field.type === "date") {
        const strVal = String(value || "").trim();
        if (field.required && !strVal) {
          newErrors[field.name] = `${field.label} is required`;
        } else if (strVal) {
          if (field.validation?.min_date && strVal < field.validation.min_date) {
            newErrors[field.name] = `Date must be on or after ${field.validation.min_date}`;
          } else if (field.validation?.max_date && strVal > field.validation.max_date) {
            newErrors[field.name] = `Date must be on or before ${field.validation.max_date}`;
          }
        }
        continue;
      }

      // text, email, tel, select, textarea, radio
      if (!field.required) continue;
      const val = String(value || "").trim();
      if (!val) {
        newErrors[field.name] = `${field.label} is required`;
      }
      if (field.type === "email" && val) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(val)) {
          newErrors[field.name] = "Invalid email address";
        }
      }
      if (field.type === "tel" && val && isEducation) {
        if (!isValidPhoneForCountry(val)) {
          newErrors[field.name] = "Please enter a valid phone number for the selected country";
        }
      }
      if (field.validation?.pattern && val) {
        const regex = new RegExp(field.validation.pattern);
        if (!regex.test(val)) {
          newErrors[field.name] = `Invalid ${field.label.toLowerCase()}`;
        }
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }

  // Find entity_select field names to exclude from custom_fields
  const entitySelectFields = steps.flatMap((s) =>
    s.fields.filter((f) => f.type === "entity_select").map((f) => f.name)
  );

  // Get entity_id from the first entity_select field that has a value
  function getEntityId(): string | null {
    for (const fieldName of entitySelectFields) {
      const value = formData[fieldName];
      if (value && typeof value === "string") {
        return value;
      }
    }
    return null;
  }

  async function savePartial() {
    const entityId = getEntityId();
    const payload: Record<string, unknown> = {
      tenant_id: tenant.id,
      session_id: sessionId,
      step: currentStep + 1,
      is_final: false,
      status: "partial",
      first_name: (formData.first_name as string) || null,
      last_name: (formData.last_name as string) || null,
      email: (formData.email as string) || null,
      phone: normalizePhoneForStorage(formData.phone as string),
      city: (formData.city as string) || null,
      country: (formData.country as string) || null,
      destinations: (formData.destinations as string[]) || [],
      field_of_study: (formData.field_of_study as string) || null,
      custom_fields: Object.fromEntries(
        Object.entries(formData).filter(
          ([k]) =>
            !["first_name", "last_name", "email", "phone", "city", "country", "destinations", "field_of_study"].includes(k) &&
            !entitySelectFields.includes(k)
        )
      ),
      form_config_id: formConfig.id,
      idempotency_key: `${sessionId}-step-${currentStep + 1}`,
      ...(leadId && { lead_id: leadId }),
      ...(entityId && { entity_id: entityId }),
      ...(isEducation && {
        intake_source: utmSource || formConfig.attribution?.default_source || "form",
        intake_medium: utmMedium || formConfig.attribution?.default_medium || null,
        intake_campaign: utmCampaign || formConfig.attribution?.default_campaign || null,
        ...(formSource && { form_source: formSource }),
        ...(refCode && { ref_code: refCode }),
      }),
    };

    try {
      const res = await fetch("/api/v1/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const result = await res.json();
        if (result.data?.id && !leadId) {
          setLeadId(result.data.id);
        }
      }
    } catch {
      // Partial save failure is non-blocking
    }
  }

  async function handleNext() {
    if (!validateStep()) return;
    await savePartial();
    setCurrentStep((s) => s + 1);
  }

  async function handleSubmit() {
    if (!validateStep()) return;
    setSubmitting(true);

    try {
      const supabase = createClient();

      // Upload files via signed URLs
      const fileUrls: Record<string, string> = {};
      for (const [key, file] of Object.entries(fileData)) {
        // Get signed upload URL from API
        const uploadRes = await fetch("/api/v1/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenant_id: tenant.id,
            file_name: file.name,
            file_size: file.size,
            mime_type: file.type,
            field_name: key,
            session_id: sessionId,
          }),
        });

        if (!uploadRes.ok) {
          const err = await uploadRes.json();
          toast.error(
            err?.error?.details?.file_size?.[0] ||
            err?.error?.details?.mime_type?.[0] ||
            err?.error?.message ||
            "File upload failed"
          );
          setSubmitting(false);
          return;
        }

        const { data: signedData } = await uploadRes.json();

        // Upload file using signed URL via Supabase client
        const { error: uploadError } = await supabase.storage
          .from("lead-documents")
          .uploadToSignedUrl(signedData.path, signedData.token, file);

        if (uploadError) {
          toast.error(`Couldn't upload ${key}. Try again.`);
          setSubmitting(false);
          return;
        }

        fileUrls[key] = signedData.public_url;
      }

      // Final save via API
      const entityId = getEntityId();
      const payload: Record<string, unknown> = {
        tenant_id: tenant.id,
        session_id: sessionId,
        step: steps.length,
        is_final: true,
        status: "new",
        first_name: formData.first_name || null,
        last_name: formData.last_name || null,
        email: formData.email || null,
        phone: normalizePhoneForStorage(formData.phone as string),
        city: formData.city || null,
        country: formData.country || null,
        destinations: (formData.destinations as string[]) || [],
        field_of_study: (formData.field_of_study as string) || null,
        custom_fields: Object.fromEntries(
          Object.entries(formData).filter(
            ([k]) =>
              !["first_name", "last_name", "email", "phone", "city", "country", "destinations", "field_of_study"].includes(k) &&
              !entitySelectFields.includes(k)
          )
        ),
        file_urls: fileUrls,
        form_config_id: formConfig.id,
        idempotency_key: `${sessionId}-final`,
        ...(leadId && { lead_id: leadId }),
        ...(entityId && { entity_id: entityId }),
        ...(isEducation && {
          intake_source: utmSource || "form",
          intake_medium: utmMedium || null,
          intake_campaign: utmCampaign || null,
          ...(formSource && { form_source: formSource }),
          ...(refCode && { ref_code: refCode }),
        }),
      };

      const res = await fetch("/api/v1/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        toast.error("Couldn't submit application. Try again.");
        setSubmitting(false);
        return;
      }

      setSubmitting(false);
      setSubmitted(true);

      // Redirect after delay
      if (formConfig.redirect_url) {
        setTimeout(() => {
          window.location.href = formConfig.redirect_url!;
        }, 3000);
      }
    } catch {
      toast.error("Something went wrong. Please try again.");
      setSubmitting(false);
    }
  }

  const bgColor = bg ? (bg.startsWith("#") ? bg : `#${bg}`) : null;
  const bgGradient = bgColor ? `linear-gradient(to bottom, ${bgColor}, #FFFFFF)` : null;

  // Warn before unload
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (Object.keys(formData).length > 0 && !submitted) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [formData, submitted]);

  if (submitted) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        {bgGradient && <style>{`html, body { background: ${bgGradient} !important; min-height: 100%; }`}</style>}
        <div className="max-w-md w-full text-center p-8">
          <CheckCircleIcon
            className="h-16 w-16 mx-auto mb-4"
            style={{ color: primaryColor }}
          />
          <h2 className="text-2xl font-bold mb-2">
            {branding.thank_you_title || "Thank You!"}
          </h2>
          <p className="text-muted-foreground">
            {branding.thank_you_message ||
              "Your application has been submitted successfully. We will get back to you soon."}
          </p>
          {formConfig.redirect_url && (
            <p className="text-sm text-muted-foreground mt-4">
              Redirecting in a few seconds...
            </p>
          )}
        </div>
      </div>
    );
  }

  if (steps.length === 0) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        {bgGradient && <style>{`html, body { background: ${bgGradient} !important; min-height: 100%; }`}</style>}
        <p className="text-muted-foreground">This form is not configured yet.</p>
      </div>
    );
  }

  const step = steps[currentStep];

  return (
    <div className="flex items-start justify-center">
      {bgGradient && <style>{`html, body { background: ${bgGradient} !important; min-height: 100%; }`}</style>}
      <div className={`w-full ${hideLabels ? (compact ? "p-3" : "p-5") : ""}`}>
        {/* Logo only */}
        {branding.logo_url && (
          <div className="text-center mb-6">
            <img
              src={branding.logo_url}
              alt={tenant.name}
              className="h-12 mx-auto"
            />
          </div>
        )}

        {/* Step indicator */}
        {steps.length > 1 && (
          <div className="flex items-center justify-center gap-2 mb-6">
            {steps.map((s, i) => (
              <div key={i} className="flex items-center gap-2">
                <div
                  className={`h-8 w-8 rounded-full flex items-center justify-center text-sm font-medium ${
                    i <= currentStep
                      ? "text-white"
                      : "bg-gray-200 text-gray-500"
                  }`}
                  style={
                    i <= currentStep
                      ? { backgroundColor: primaryColor }
                      : undefined
                  }
                >
                  {i + 1}
                </div>
                {i < steps.length - 1 && (
                  <div
                    className={`h-0.5 w-8 ${
                      i < currentStep ? "" : "bg-gray-200"
                    }`}
                    style={
                      i < currentStep
                        ? { backgroundColor: primaryColor }
                        : undefined
                    }
                  />
                )}
              </div>
            ))}
          </div>
        )}

        {/* Form card */}
        <div>
          {!hideLabels && step.title && (
            <h2 className="text-base font-semibold mb-4">{toTitleCase(step.title!)}</h2>
          )}

          <div className={`flex flex-wrap ${hideLabels ? (compact ? "gap-3" : "gap-5") : "gap-4"}`}>
            {step.fields.map((field) => {
              if (!isFieldVisible(field)) return null;

              const gap = hideLabels ? "0.625rem" : "0.5rem";
              const widthMap: Record<string, string> = {
                half: `calc(50% - ${gap})`,
                third: `calc(33.33% - ${gap} * 1.33)`,
                "two-thirds": `calc(66.67% - ${gap} * 0.67)`,
              };
              const fieldWidth = widthMap[field.width || ""] || "100%";

              return (
                <div
                  key={field.name}
                  className={hideLabels ? "" : "space-y-1.5"}
                  style={{ width: fieldWidth }}
                >
                  {!hideLabels && (
                    <Label htmlFor={field.name}>
                      {toTitleCase(field.label)}
                      {field.required && (
                        <span className="text-red-500 ml-1">*</span>
                      )}
                    </Label>
                  )}

                  {field.type === "select" && (
                    <Select
                      value={String(formData[field.name] || "")}
                      onValueChange={(val) =>
                        setFormData((d) => {
                          const next = { ...d, [field.name]: val };
                          // If a phone field elsewhere in this step is linked to
                          // this select (field.country_field), its dial code is
                          // driven entirely by this value now — keep the stored
                          // number's dial code in sync immediately, so a change
                          // here is never silently lost if the visitor doesn't
                          // type another digit afterward.
                          for (const f of step.fields) {
                            if (f.type === "tel" && f.country_field === field.name) {
                              const opt = field.options?.find((o) => o.value === val);
                              if (opt?.dial_code) {
                                const parsed = parseStoredPhone(String(d[f.name] || ""));
                                if (parsed.localNumber) {
                                  next[f.name] = formatPhoneForStorage(opt.dial_code, parsed.localNumber);
                                }
                              }
                            }
                          }
                          return next;
                        })
                      }
                    >
                      <SelectTrigger className={`w-full font-normal ${compactSelect}`} style={{ color: "#6b7280", ...(hideLabels ? { height: compact ? 32 : 40 } : {}) }}>
                        <SelectValue
                          placeholder={field.placeholder ? toTitleCase(field.placeholder) : "Select..."}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {field.options?.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {toTitleCase(opt.label)}{opt.dial_code ? ` (${opt.dial_code})` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}

                  {field.type === "textarea" && (
                    <Textarea
                      id={field.name}
                      placeholder={field.placeholder ? toTitleCase(field.placeholder) : undefined}
                      value={String(formData[field.name] || "")}
                      className={fieldBg}
                      onChange={(e) =>
                        setFormData((d) => ({
                          ...d,
                          [field.name]: e.target.value,
                        }))
                      }
                    />
                  )}

                  {field.type === "file" && (
                    <Input
                      id={field.name}
                      type="file"
                      className={fieldBg}
                      accept={
                        field.validation?.accepted_types?.join(",") ||
                        ".pdf,.jpg,.jpeg,.png"
                      }
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          const maxMb =
                            field.validation?.max_size_mb || 100;
                          if (file.size > maxMb * 1024 * 1024) {
                            setErrors((errs) => ({
                              ...errs,
                              [field.name]: `File too large (max ${maxMb}MB)`,
                            }));
                            return;
                          }
                          setFileData((d) => ({ ...d, [field.name]: file }));
                          setErrors((errs) => {
                            const next = { ...errs };
                            delete next[field.name];
                            return next;
                          });
                        }
                      }}
                    />
                  )}

                  {(field.type === "text" ||
                    field.type === "email") && (
                    <Input
                      id={field.name}
                      type={field.type}
                      placeholder={field.placeholder ? toTitleCase(field.placeholder) : undefined}
                      className={compactInput}
                      style={hideLabels ? { height: compact ? 32 : 40 } : undefined}
                      value={String(formData[field.name] || "")}
                      onChange={(e) =>
                        setFormData((d) => ({
                          ...d,
                          [field.name]: e.target.value,
                        }))
                      }
                    />
                  )}

                  {field.type === "tel" && (() => {
                    const parsedPhone = parseStoredPhone(String(formData[field.name] || ""));
                    const derivedCountry = findPhoneCountryValue(parsedPhone.dialCode || DEFAULT_DIAL_CODE);

                    // Legacy link: a separate "Country" select field whose
                    // options carry a dial_code (real forms seeded before the
                    // builder UI existed — Enquiry Form, Test Prep Form). When
                    // linked, the phone's dial code is fully driven by that
                    // field: the picker below becomes a read-only display, not
                    // a second independent control, so there's exactly one
                    // place to change country and it can never drift out of
                    // sync with what's actually stored (see the select
                    // handler above, which keeps the stored value in step).
                    let linkedCountry: string | undefined;
                    const linkedField = field.country_field
                      ? step.fields.find((f) => f.name === field.country_field)
                      : undefined;
                    // Only treat this as linked if the target field can actually
                    // supply a dial code — a country_field pointing at a select
                    // with no dial_code options (misconfigured) would otherwise
                    // lock the chip to DEFAULT_DIAL_CODE with no way to override
                    // it. Falls back to the normal interactive picker instead.
                    const isLinked = Boolean(linkedField?.options?.some((o) => o.dial_code));
                    if (linkedField) {
                      const linkedValue = formData[linkedField.name];
                      const linkedOption = linkedValue
                        ? linkedField.options?.find((o) => o.value === linkedValue)
                        : undefined;
                      if (linkedOption?.dial_code) {
                        linkedCountry = findPhoneCountryValue(linkedOption.dial_code);
                      }
                    }

                    const selectedCountry = isLinked
                      ? (linkedCountry ?? derivedCountry)
                      : (parsedPhone.localNumber
                          ? derivedCountry
                          : (phoneCountryOverride[field.name] ?? derivedCountry));
                    const currentDialCode = phoneCodeMap[selectedCountry] || DEFAULT_DIAL_CODE;

                    function handleCountryChange(countryValue: string) {
                      setPhoneCountryOverride((o) => ({ ...o, [field.name]: countryValue }));
                      const newDialCode = phoneCodeMap[countryValue] || DEFAULT_DIAL_CODE;
                      if (parsedPhone.localNumber) {
                        setFormData((d) => ({
                          ...d,
                          [field.name]: formatPhoneForStorage(newDialCode, parsedPhone.localNumber),
                        }));
                      }
                    }

                    function handleNumberChange(num: string) {
                      setFormData((d) => ({
                        ...d,
                        [field.name]: num ? formatPhoneForStorage(currentDialCode, num) : "",
                      }));
                    }

                    return (
                      <div className="flex" style={hideLabels ? { height: compact ? 32 : 40 } : undefined}>
                        {isLinked ? (
                          <div
                            className={`border-input flex w-[92px] shrink-0 items-center rounded-md rounded-r-none border border-r-0 bg-transparent px-2.5 py-2 text-sm font-normal ${hideLabels ? compactSelect : "bg-white"}`}
                            style={{ color: "#6b7280", ...(hideLabels ? { height: compact ? 32 : 40 } : {}) }}
                          >
                            {currentDialCode}
                          </div>
                        ) : (
                          <Combobox
                            value={selectedCountry}
                            onChange={handleCountryChange}
                            options={PHONE_COUNTRY_OPTIONS}
                            searchPlaceholder="Search country..."
                            emptyText="No country found."
                            trigger={
                              <button
                                type="button"
                                className={`border-input flex w-[92px] shrink-0 items-center justify-between gap-1 rounded-md rounded-r-none border border-r-0 bg-transparent px-2.5 py-2 text-sm font-normal outline-none ${hideLabels ? compactSelect : "bg-white"}`}
                                style={{ color: "#6b7280", ...(hideLabels ? { height: compact ? 32 : 40 } : {}) }}
                              >
                                {currentDialCode}
                                <CaretDownIcon className="size-4 shrink-0 opacity-50" />
                              </button>
                            }
                          />
                        )}
                        <Input
                          id={field.name}
                          type="tel"
                          placeholder={field.placeholder ? toTitleCase(field.placeholder) : undefined}
                          value={parsedPhone.localNumber}
                          className={`${compactInput} rounded-l-none ${hideLabels ? "rounded-r-[10px]" : ""}`}
                          style={hideLabels ? { height: compact ? 32 : 40 } : undefined}
                          onChange={(e) => handleNumberChange(e.target.value)}
                        />
                      </div>
                    );
                  })()}

                  {field.type === "checkbox" && field.options && field.options.length > 0 && (
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                      {field.options.map((opt) => {
                        const selected = Array.isArray(formData[field.name])
                          ? (formData[field.name] as string[])
                          : [];
                        const checked = selected.includes(opt.value);
                        return (
                          <label
                            key={opt.value}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setFormData((d) => {
                                  const current = Array.isArray(d[field.name])
                                    ? (d[field.name] as string[])
                                    : [];
                                  const next = e.target.checked
                                    ? [...current, opt.value]
                                    : current.filter((v) => v !== opt.value);
                                  return { ...d, [field.name]: next };
                                })
                              }
                              className="h-4 w-4 rounded border-gray-300"
                            />
                            <span className="text-sm">{toTitleCase(opt.label)}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {field.type === "checkbox" && (!field.options || field.options.length === 0) && (
                    <div className="flex items-center gap-2">
                      <input
                        id={field.name}
                        type="checkbox"
                        checked={!!formData[field.name]}
                        onChange={(e) =>
                          setFormData((d) => ({
                            ...d,
                            [field.name]: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 rounded border-gray-300"
                      />
                      {field.placeholder && (
                        <span className="text-sm text-muted-foreground">
                          {field.placeholder.toLowerCase().includes("terms & conditions") ? (
                            <>
                              {toTitleCase(field.placeholder.split(/terms & conditions/i)[0])}
                              {field.terms_url ? (
                                <a href={field.terms_url} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">
                                  Terms &amp; Conditions
                                </a>
                              ) : (
                                <span>Terms &amp; Conditions</span>
                              )}
                              {toTitleCase(field.placeholder.split(/terms & conditions/i)[1] || "")}
                            </>
                          ) : (
                            toTitleCase(field.placeholder)
                          )}
                        </span>
                      )}
                    </div>
                  )}

                  {field.type === "radio" && field.options && (
                    <div className="space-y-2">
                      {field.options.map((opt) => (
                        <label
                          key={opt.value}
                          className="flex items-center gap-2 cursor-pointer"
                        >
                          <input
                            type="radio"
                            name={field.name}
                            value={opt.value}
                            checked={formData[field.name] === opt.value}
                            onChange={(e) =>
                              setFormData((d) => ({
                                ...d,
                                [field.name]: e.target.value,
                              }))
                            }
                            className="h-4 w-4 border-gray-300"
                          />
                          <span className="text-sm">{toTitleCase(opt.label)}</span>
                        </label>
                      ))}
                    </div>
                  )}

                  {field.type === "entity_select" && (
                    <EntitySelectField
                      tenantId={tenant.id}
                      value={String(formData[field.name] || "")}
                      onChange={(entityId) =>
                        setFormData((d) => ({ ...d, [field.name]: entityId }))
                      }
                      placeholder={field.placeholder ? toTitleCase(field.placeholder) : "Select..."}
                      className={`w-full font-normal text-muted-foreground ${compactSelect}`}
                      style={hideLabels ? { height: compact ? 32 : 40 } : undefined}
                    />
                  )}

                  {field.type === "date" && (
                    <Input
                      id={field.name}
                      type="date"
                      className={compactInput}
                      style={hideLabels ? { height: compact ? 32 : 40 } : undefined}
                      value={String(formData[field.name] || "")}
                      min={field.validation?.min_date}
                      max={field.validation?.max_date}
                      onChange={(e) =>
                        setFormData((d) => ({
                          ...d,
                          [field.name]: e.target.value,
                        }))
                      }
                    />
                  )}

                  {field.type === "number" && (
                    <Input
                      id={field.name}
                      type="number"
                      className={compactInput}
                      style={hideLabels ? { height: compact ? 32 : 40 } : undefined}
                      placeholder={field.placeholder ? toTitleCase(field.placeholder) : undefined}
                      value={String(formData[field.name] ?? "")}
                      min={field.validation?.min}
                      max={field.validation?.max}
                      onChange={(e) =>
                        setFormData((d) => ({
                          ...d,
                          [field.name]: e.target.value === "" ? "" : Number(e.target.value),
                        }))
                      }
                    />
                  )}

                  {errors[field.name] && (
                    <p className="text-xs text-red-500">{errors[field.name]}</p>
                  )}
                </div>
              );
            })}
          </div>

          {/* Privacy policy text */}
          {isLastStep && branding.privacy_url && (
            <p className={`text-sm text-muted-foreground ${compact ? "mt-3" : "mt-6"}`}>
              By submitting, I agree to the processing of my personal data in accordance with our{" "}
              <a
                href={branding.privacy_url}
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-foreground"
              >
                Privacy Policy
              </a>
              .
            </p>
          )}

          {/* Navigation buttons */}
          <div className={`flex ${compact ? "mt-3" : "mt-6"} ${hideLabels ? "flex-col" : "justify-center"}`}>
            {currentStep > 0 ? (
              <Button
                variant="outline"
                onClick={() => setCurrentStep((s) => s - 1)}
              >
                <CaretLeftIcon className="h-4 w-4 mr-1" />
                Back
              </Button>
            ) : (
              <div />
            )}

            {isLastStep ? (
              <Button
                onClick={handleSubmit}
                disabled={submitting}
                className={hideLabels ? "w-full text-base py-6" : ""}
                style={{ backgroundColor: primaryColor }}
              >
                {submitting ? (
                  <>
                    <CircleNotchIcon className="h-4 w-4 mr-2 animate-spin" />
                    Submitting...
                  </>
                ) : (
                  toTitleCase(buttonText)
                )}
              </Button>
            ) : (
              <Button
                onClick={handleNext}
                style={{ backgroundColor: primaryColor }}
              >
                Next
                <CaretRightIcon className="h-4 w-4 ml-1" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
