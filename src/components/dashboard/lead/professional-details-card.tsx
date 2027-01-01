"use client";

import { shownCustomFields } from "@/lib/leads/hidden-custom-fields";
import { useState } from "react";
import { PencilSimpleIcon, XIcon, CheckIcon, CircleNotchIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { InfoSection } from "./info-section";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { isReservedCustomField } from "@/lib/leads/reserved-custom-fields";
import { isValidPhoneForCountry } from "@/lib/phone-utils";

// Standard professional fields for B2B leads
const PROFESSIONAL_FIELDS = [
  { key: "company", label: "Company" },
  { key: "designation", label: "Designation" },
  { key: "address", label: "Address" },
  { key: "office_phone", label: "Office Phone" },
] as const;

interface ProfessionalDetailsCardProps {
  leadId: string;
  customFields: Record<string, unknown>;
  onFieldsUpdate: (fields: Record<string, unknown>) => void;
  isAdmin: boolean;
  industryId?: string | null;
}

export function ProfessionalDetailsCard({
  leadId,
  customFields,
  onFieldsUpdate,
  isAdmin,
  industryId,
}: ProfessionalDetailsCardProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Get other custom fields that aren't in our standard professional fields
  const professionalFieldKeys: string[] = PROFESSIONAL_FIELDS.map((f) => f.key);
  const otherFields = Object.entries(shownCustomFields(customFields)).filter(
    ([key, value]) =>
      !professionalFieldKeys.includes(key) &&
      value != null &&
      value !== "" &&
      !isReservedCustomField(key, industryId)
  );

  // Check if any professional fields have values
  const hasProfessionalData = PROFESSIONAL_FIELDS.some(
    (f) => customFields[f.key] != null && customFields[f.key] !== ""
  );

  const startEditing = () => {
    // Initialize edit values with current values
    const initial: Record<string, string> = {};
    PROFESSIONAL_FIELDS.forEach((f) => {
      initial[f.key] = String(customFields[f.key] || "");
    });
    setEditValues(initial);
    setIsEditing(true);
  };

  const cancelEditing = () => {
    setIsEditing(false);
    setEditValues({});
    setFieldErrors({});
  };

  const saveChanges = async () => {
    if (
      industryId === "education_consultancy" &&
      editValues.office_phone?.trim() &&
      !isValidPhoneForCountry(editValues.office_phone.trim())
    ) {
      setFieldErrors({ office_phone: "Please enter a valid phone number for the selected country" });
      return;
    }
    setFieldErrors({});

    setIsSaving(true);
    try {
      // Merge edited professional fields with other custom fields
      const updatedCustomFields = { ...customFields };
      PROFESSIONAL_FIELDS.forEach((f) => {
        const value = editValues[f.key]?.trim();
        if (value) {
          updatedCustomFields[f.key] = value;
        } else {
          // Remove empty fields
          delete updatedCustomFields[f.key];
        }
      });

      const res = await fetch(`/api/v1/leads/${leadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ custom_fields: updatedCustomFields }),
      });

      if (!res.ok) throw new Error("Couldn't update. Try again.");

      onFieldsUpdate(updatedCustomFields);
      setIsEditing(false);
      toast.success("Details updated");
    } catch {
      toast.error("Couldn't save changes. Try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleInputChange = (key: string, value: string) => {
    setEditValues((prev) => ({ ...prev, [key]: value }));
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const headerAction = isEditing ? (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2"
        onClick={cancelEditing}
        disabled={isSaving}
      >
        <XIcon className="h-3.5 w-3.5 mr-1" />
        Cancel
      </Button>
      <Button
        size="sm"
        className="h-7 px-2"
        onClick={saveChanges}
        disabled={isSaving}
      >
        {isSaving ? (
          <CircleNotchIcon className="h-3.5 w-3.5 mr-1 animate-spin" />
        ) : (
          <CheckIcon className="h-3.5 w-3.5 mr-1" />
        )}
        Save
      </Button>
    </div>
  ) : isAdmin ? (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 px-2 text-muted-foreground hover:text-foreground"
      onClick={startEditing}
    >
      <PencilSimpleIcon className="h-3.5 w-3.5 mr-1" />
      Edit
    </Button>
  ) : undefined;

  return (
    <InfoSection
      title="Professional Details"
      defaultOpen={false}
      titleClassName="text-base font-semibold text-foreground normal-case tracking-normal"
      headerAction={headerAction}
    >
      <div className="grid gap-3">
        {isEditing ? (
          // Edit mode - show inputs for all standard fields
          PROFESSIONAL_FIELDS.map((field) => (
            <div key={field.key} className="grid grid-cols-[140px_1fr] gap-4 text-sm items-center">
              <span className="text-muted-foreground">{field.label}</span>
              <div>
                <Input
                  value={editValues[field.key] || ""}
                  onChange={(e) => handleInputChange(field.key, e.target.value)}
                  placeholder={`Enter ${field.label.toLowerCase()}`}
                  className="h-8 text-sm"
                  type={field.key === "office_phone" ? "tel" : "text"}
                />
                {fieldErrors[field.key] && (
                  <p className="text-xs text-destructive mt-1">{fieldErrors[field.key]}</p>
                )}
              </div>
            </div>
          ))
        ) : hasProfessionalData ? (
          // View mode with data
          PROFESSIONAL_FIELDS.map((field) => {
            const value = customFields[field.key];
            if (value == null || value === "") return null;
            return (
              <div key={field.key} className="grid grid-cols-[140px_1fr] gap-4 text-sm">
                <span className="text-muted-foreground">{field.label}</span>
                <span className="font-medium">{String(value)}</span>
              </div>
            );
          })
        ) : (
          // Empty state
          <div className="text-sm text-muted-foreground py-2">
            No professional details added.{" "}
            {isAdmin && (
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={startEditing}
              >
                Add details
              </button>
            )}
          </div>
        )}

        {/* Other custom fields (non-professional, read-only) */}
        {!isEditing && otherFields.length > 0 && (
          <>
            {hasProfessionalData && <div className="border-t my-2" />}
            {otherFields.map(([key, value]) => (
              <div key={key} className="grid grid-cols-[140px_1fr] gap-4 text-sm">
                <span className="text-muted-foreground">{formatFieldLabel(key)}</span>
                <span className="font-medium">{String(value)}</span>
              </div>
            ))}
          </>
        )}
      </div>
    </InfoSection>
  );
}

function formatFieldLabel(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
