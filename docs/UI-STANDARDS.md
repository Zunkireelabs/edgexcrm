# UI standards (EdgeX)

Use these shared pieces in **new code**. Phase 3 of the UI clean-up (EDGEX-195) moves old pages over; until then, old pages may still differ. All pieces are in `src/components/ui/`.

## Confirm before a destructive action: `ConfirmDialog` / `useConfirm`
Never use the browser's `confirm()`.
```tsx
const { confirm, confirmDialog } = useConfirm();          // render {confirmDialog} once
if (!(await confirm({ title: "Delete this rule?", description: "This can't be undone." }))) return;
```
For a dialog you control yourself: `<ConfirmDialog open onOpenChange title confirmLabel="Delete" onConfirm={async () => { … }} />`. Use `tone="default"` for a non-destructive confirm.

## Page titles: `PageTitle` (18px semibold)
```tsx
<PageTitle description="All your leads" actions={<Button>New lead</Button>}>Leads</PageTitle>
```

## Section headings: `SectionHeading` (14px, sentence case)
No UPPERCASE labels, no wide letter-spacing.
```tsx
<SectionHeading right={<button>Edit</button>}>Details</SectionHeading>
```

## Nothing here yet: `EmptyState`
```tsx
<EmptyState icon={<NotePencilIcon />} title="No notes yet" line="Add the first one." cta="Add note" onCta={add} />
```

## Toast wording
Errors: **"Couldn't <action>. Try again."** (or without "Try again." when retrying won't help). Never "Failed to…" or "Could not…". Copy confirmations: "Copied" / "Link copied". Never use `alert()`.

A test (`src/components/ui/ui-consistency-guard.test.ts`) fails on `alert()` and on old error wording, and checks that these shared pieces stay free of uppercase headings.
