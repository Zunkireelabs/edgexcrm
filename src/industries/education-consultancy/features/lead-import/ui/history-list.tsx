"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { resultText } from "../lib/history";
import { call, type ImportListItem } from "./api";
import { RowsTable } from "./parts";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** The newest imports, so Undo and the download can be found again after the page was closed. */
export function HistoryList({ kind, onOpen }: { kind: "lead" | "contact"; onOpen: (id: string) => void }) {
  const [items, setItems] = useState<ImportListItem[]>([]);
  useEffect(() => {
    // A list that cannot be read is not shown: uploading still works.
    call<ImportListItem[]>(`?kind=${kind}`).then(setItems).catch(() => {});
  }, [kind]);
  if (items.length === 0) return null;
  return (
    <div className="mt-4">
      <h3 className="m-0 mb-2 text-[13px] font-semibold">Last imports</h3>
      <RowsTable
        head={["File", "Date", "Result", ""]}
        rows={items.map((i) => ({
          key: i.id,
          cells: [
            i.file_name,
            day(i.created_at),
            resultText(i),
            <Button key="o" look="v2" variant="secondary" size="sm" aria-label={`Open ${i.file_name}`} onClick={() => onOpen(i.id)}>Open</Button>,
          ],
        }))}
      />
    </div>
  );
}
