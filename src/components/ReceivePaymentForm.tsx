import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Search, Settings, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useCompany } from "@/lib/company";
import { fmtDate, peso, todayISO } from "@/lib/format";
import { round2 } from "@/lib/ph-tax";
import {
  autoApplyOldestFirst,
  computeInvoiceOpenBalance,
  computePaymentSummary,
  deriveInvoiceStatus,
  isInvoiceOverdue,
  type CustomerCreditItem,
  type OpenInvoiceItem,
} from "@/lib/payments";
import { writeAuditLog } from "@/lib/txn-lookups";
import { CustomerSelect, type CustomerOption } from "@/components/EntitySelects";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const PAYMENT_METHODS = ["Cash", "Cheque", "Bank transfer", "GCash", "Credit card", "Other"] as const;
const DEPOSIT_ACCOUNTS = [
  "Undeposited Funds",
  "Cash on Hand",
  "BDO Checking",
  "BPI Savings",
] as const;

export interface ReceivePaymentFormProps {
  initialCustomerId?: string | undefined;
  initialInvoiceId?: string | undefined;
  onClose: () => void;
  onSaved: () => void;
}

export function ReceivePaymentForm({
  initialCustomerId,
  initialInvoiceId,
  onClose,
  onSaved,
}: ReceivePaymentFormProps) {
  const { companyId, canWrite } = useCompany();
  const qc = useQueryClient();

  const [customerId, setCustomerId] = useState(initialCustomerId ?? "");
  const [customerName, setCustomerName] = useState("");
  const [email, setEmail] = useState("");
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [ccEmail, setCcEmail] = useState("");
  const [bccEmail, setBccEmail] = useState("");
  const [sendLater, setSendLater] = useState(false);

  const [paymentDate, setPaymentDate] = useState(todayISO());
  const [paymentMethod, setPaymentMethod] = useState<string>("");
  const [referenceNo, setReferenceNo] = useState("");
  const [chequeNo, setChequeNo] = useState("");
  const [chequeBank, setChequeBank] = useState("");
  const [chequeDate, setChequeDate] = useState(todayISO());
  const [depositAccount, setDepositAccount] = useState<string>("Undeposited Funds");
  const [amountReceived, setAmountReceived] = useState<number>(0);
  const [confirmUnappliedCredit, setConfirmUnappliedCredit] = useState(true);
  const [comment, setComment] = useState("");

  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [selectedCredits, setSelectedCredits] = useState<Set<string>>(new Set());

  const [invSearch, setInvSearch] = useState("");
  const [invTab, setInvTab] = useState<"all" | "overdue" | "due_month">("all");
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [findDialogOpen, setFindDialogOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [preselectedInvoiceId, setPreselectedInvoiceId] = useState<string | undefined>(initialInvoiceId);
  const [saving, setSaving] = useState(false);

  // Load initial customer details if initialCustomerId or initialInvoiceId is passed
  useEffect(() => {
    if (!companyId) return;
    if (initialInvoiceId && !initialCustomerId) {
      (async () => {
        const { data } = await supabase
          .from("transactions")
          .select("party_id, party_name")
          .eq("id", initialInvoiceId)
          .maybeSingle();
        if (data?.party_id) {
          setCustomerId(data.party_id);
          setCustomerName(data.party_name ?? "");
        }
      })();
    } else if (initialCustomerId) {
      (async () => {
        const { data } = await supabase
          .from("customers")
          .select("name, email")
          .eq("id", initialCustomerId)
          .maybeSingle();
        if (data) {
          setCustomerName(data.name ?? "");
          if (data.email) setEmail(data.email);
        }
      })();
    }
  }, [companyId, initialCustomerId, initialInvoiceId]);

  // Fetch ONLY the selected customer's open invoices (sorted by due_date asc, txn_date asc)
  const openInvoicesQ = useQuery({
    queryKey: ["customer-open-invoices", companyId, customerId],
    enabled: !!companyId && !!customerId,
    queryFn: async (): Promise<OpenInvoiceItem[]> => {
      const { data, error } = await (supabase
        .from("transactions")
        .select("id, ref_no, type, txn_date, due_date, party_id, total, amount_due, balance, wht1_amount, wht2_amount, ewt_amount, deposit_amount, status, voided, archived")
        .eq("company_id", companyId)
        .eq("party_id", customerId)
        .eq("voided", false)
        .eq("archived", false)
        .in("type", ["invoice", "journal_entry"] as any)
        .in("status", ["open", "partially_paid"] as any)
        .order("due_date", { ascending: true, nullsFirst: false })
        .order("txn_date", { ascending: true }) as any);
      if (error) throw error;

      return (data ?? [])
        .map((t: any) => {
          const netDue = computeInvoiceOpenBalance({
            total: Number(t.total ?? 0),
            wht1Amount: Number(t.wht1_amount ?? 0),
            wht2Amount: Number(t.wht2_amount ?? 0),
            ewtAmount: Number(t.ewt_amount ?? 0),
            depositAmount: Number(t.deposit_amount ?? 0),
            paidAmount: 0,
          });
          const rawBal = Number(t.balance ?? 0);
          const openBal =
            t.status === "open" && rawBal === 0 && netDue > 0
              ? netDue
              : Math.max(0, round2(rawBal || Number(t.amount_due ?? netDue)));
          return {
            id: t.id,
            ref_no: t.ref_no,
            type: t.type,
            txn_date: t.txn_date,
            due_date: t.due_date ?? null,
            party_id: t.party_id,
            original_amount: netDue || Number(t.amount_due ?? t.total ?? 0),
            open_balance: openBal,
            voided: Boolean(t.voided),
          };
        })
        .filter((i: OpenInvoiceItem) => i.open_balance > 0);
    },
  });

  // Fetch customer's available credits (credit memos, returns, or unapplied payments)
  const creditsQ = useQuery({
    queryKey: ["customer-credits", companyId, customerId],
    enabled: !!companyId && !!customerId,
    queryFn: async (): Promise<CustomerCreditItem[]> => {
      const [{ data: memos }, { data: unappliedPays }] = await Promise.all([
        supabase
          .from("transactions")
          .select("id, ref_no, type, txn_date, balance, total")
          .eq("company_id", companyId)
          .eq("party_id", customerId)
          .eq("voided", false)
          .in("type", ["credit_memo", "return"])
          .gt("balance", 0),
        supabase
          .from("transactions")
          .select("id, ref_no, type, txn_date, unapplied_amount")
          .eq("company_id", companyId)
          .eq("party_id", customerId)
          .eq("voided", false)
          .eq("type", "payment")
          .gt("unapplied_amount", 0),
      ]);
      const list: CustomerCreditItem[] = [
        ...(memos ?? []).map((m: any) => ({
          id: m.id,
          ref_no: m.ref_no,
          type: m.type,
          txn_date: m.txn_date,
          available_credit: Number(m.balance ?? m.total ?? 0),
        })),
        ...(unappliedPays ?? []).map((p: any) => ({
          id: p.id,
          ref_no: p.ref_no,
          type: p.type,
          txn_date: p.txn_date,
          available_credit: Number(p.unapplied_amount ?? 0),
        })),
      ];
      return list;
    },
  });

  // Auto-select preselected invoice once openInvoicesQ loads
  useEffect(() => {
    if (!preselectedInvoiceId || !openInvoicesQ.data) return;
    const match = openInvoicesQ.data.find((i) => i.id === preselectedInvoiceId);
    if (match) {
      setAllocations({ [match.id]: match.open_balance });
      setAmountReceived(match.open_balance);
      setPreselectedInvoiceId(undefined);
    }
  }, [preselectedInvoiceId, openInvoicesQ.data]);

  // Dialog search across customers by invoice number
  const findInvoiceQ = useQuery({
    queryKey: ["find-invoice-across-customers", companyId, findQuery],
    enabled: findDialogOpen && !!companyId && findQuery.trim().length >= 1,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transactions")
        .select("id, ref_no, txn_date, due_date, party_id, party_name, balance")
        .eq("company_id", companyId)
        .eq("type", "invoice")
        .eq("voided", false)
        .gt("balance", 0)
        .ilike("ref_no", `%${findQuery.trim()}%`)
        .limit(20);
      if (error) throw error;
      return data ?? [];
    },
  });

  const openInvoices = openInvoicesQ.data ?? [];
  const credits = creditsQ.data ?? [];
  const totalOpenBalance = useMemo(
    () => round2(openInvoices.reduce((s, i) => s + i.open_balance, 0)),
    [openInvoices],
  );
  const totalAvailableCredits = useMemo(
    () => round2(credits.reduce((s, c) => s + c.available_credit, 0)),
    [credits],
  );
  const customerBalance = round2(totalOpenBalance - totalAvailableCredits);

  const creditsAppliedAmount = useMemo(
    () =>
      round2(
        credits
          .filter((c) => selectedCredits.has(c.id))
          .reduce((s, c) => s + c.available_credit, 0),
      ),
    [credits, selectedCredits],
  );

  const summary = useMemo(
    () =>
      computePaymentSummary({
        amountReceived,
        allocations,
        creditsApplied: creditsAppliedAmount,
      }),
    [amountReceived, allocations, creditsAppliedAmount],
  );

  const today = todayISO();
  const currentMonthPrefix = today.slice(0, 7);

  const filteredInvoices = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    return openInvoices.filter((inv) => {
      if (q && !inv.ref_no.toLowerCase().includes(q)) return false;
      if (filterFrom && inv.txn_date < filterFrom) return false;
      if (filterTo && inv.txn_date > filterTo) return false;
      const overdue = isInvoiceOverdue({ dueDate: inv.due_date, openBalance: inv.open_balance, todayIso: today });
      if ((overdueOnly || invTab === "overdue") && !overdue) return false;
      if (invTab === "due_month" && (!inv.due_date || !inv.due_date.startsWith(currentMonthPrefix))) return false;
      return true;
    });
  }, [openInvoices, invSearch, filterFrom, filterTo, overdueOnly, invTab, today, currentMonthPrefix]);

  const totalPages = Math.max(1, Math.ceil(filteredInvoices.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredInvoices.slice((safePage - 1) * pageSize, safePage * pageSize);

  const handleToggleInvoice = (inv: OpenInvoiceItem, checked: boolean) => {
    const next = { ...allocations };
    if (checked) {
      next[inv.id] = inv.open_balance;
    } else {
      delete next[inv.id];
    }
    setAllocations(next);
    const sum = round2(Object.values(next).reduce((s, v) => s + v, 0));
    setAmountReceived(Math.max(0, round2(sum - creditsAppliedAmount)));
  };

  const handleEditPaymentCell = (inv: OpenInvoiceItem, raw: string) => {
    const parsed = Math.max(0, Math.min(inv.open_balance, parseFloat(raw) || 0));
    const next = { ...allocations };
    if (parsed > 0) next[inv.id] = round2(parsed);
    else delete next[inv.id];
    setAllocations(next);
    const sum = round2(Object.values(next).reduce((s, v) => s + v, 0));
    setAmountReceived(Math.max(0, round2(sum - creditsAppliedAmount)));
  };

  const handleAmountReceivedChange = (raw: string) => {
    const amt = Math.max(0, parseFloat(raw) || 0);
    setAmountReceived(amt);
    const totalAvail = round2(amt + creditsAppliedAmount);
    const res = autoApplyOldestFirst(openInvoices, totalAvail);
    setAllocations(res.allocations);
  };

  const handleSave = async (closeAfter: boolean) => {
    if (!companyId) return;
    if (!canWrite) return void toast.error("Read-only users cannot record payments");
    if (!customerId) return void toast.error("Please select a customer");
    if (!paymentMethod) return void toast.error("Please choose a payment method");
    if (amountReceived <= 0 && creditsAppliedAmount <= 0) {
      return void toast.error("Amount received must be greater than 0");
    }
    if (summary.isUnderpaid) {
      return void toast.error("Applied payment exceeds Amount received + Credits");
    }
    const appliedEntries = Object.entries(allocations).filter(([, amt]) => amt > 0);
    if (appliedEntries.length === 0 && !(summary.amountToCredit > 0 && confirmUnappliedCredit)) {
      return void toast.error("Select at least one invoice or confirm saving as customer credit");
    }

    setSaving(true);
    try {
      // Generate PAY- ref_no via doc_sequences
      let refNo = "";
      const seqRes = await supabase.rpc("next_doc_no" as any, {
        _company: companyId,
        _type: "payment",
        _prefix: "PAY-",
      });
      if (!seqRes.error && seqRes.data) {
        refNo = String(seqRes.data);
      } else {
        refNo = `PAY-${Date.now().toString().slice(-6)}`;
      }

      const payload: Record<string, unknown> = {
        company_id: companyId,
        type: "payment",
        ref_no: refNo,
        txn_date: paymentDate,
        party_type: "customer",
        party_id: customerId,
        party_name: customerName,
        status: summary.amountToCredit > 0 ? "unapplied" : "paid",
        total: amountReceived,
        amount_due: 0,
        balance: 0,
        payment_method: paymentMethod,
        deposit_account_id: depositAccount,
        deposit_account: depositAccount,
        payment_reference: referenceNo.trim() || null,
        cheque_no: paymentMethod === "Cheque" ? chequeNo.trim() || null : null,
        cheque_bank: paymentMethod === "Cheque" ? chequeBank.trim() || null : null,
        cheque_date: paymentMethod === "Cheque" ? chequeDate || null : null,
        applied_amount: summary.amountToApply,
        unapplied_amount: summary.amountToCredit,
        comment: comment.trim() || null,
        notes: comment.trim() || null,
      };

      let ins = await supabase.from("transactions").insert(payload as any).select("id").single();
      if (ins.error && /column .* does not exist/i.test(ins.error.message)) {
        const fb = { ...payload };
        delete fb["deposit_account_id"];
        delete fb["deposit_account"];
        delete fb["payment_reference"];
        delete fb["cheque_no"];
        delete fb["cheque_bank"];
        delete fb["cheque_date"];
        delete fb["applied_amount"];
        delete fb["unapplied_amount"];
        ins = await supabase.from("transactions").insert(fb as any).select("id").single();
      }
      if (ins.error) throw ins.error;
      const paymentId = ins.data.id;

      // Insert payment_applications and update each invoice's balance & status
      if (appliedEntries.length > 0) {
        const appRows = appliedEntries.map(([invoiceId, amt]) => ({
          company_id: companyId,
          payment_id: paymentId,
          invoice_id: invoiceId,
          amount: round2(amt),
        }));
        const appRes = await supabase.from("payment_applications" as any).insert(appRows as any);
        if (appRes.error && /payment_applications|does not exist/i.test(appRes.error.message)) {
          toast.warning("Payment saved, but database update is required for payment_applications.");
        } else if (appRes.error) {
          throw appRes.error;
        }

        for (const [invoiceId, amt] of appliedEntries) {
          const inv = openInvoices.find((i) => i.id === invoiceId);
          if (!inv) continue;
          const nextBal = Math.max(0, round2(inv.open_balance - amt));
          const nextStatus = deriveInvoiceStatus({
            openBalance: nextBal,
            originalAmountDue: inv.original_amount,
          });
          await supabase
            .from("transactions")
            .update({ balance: nextBal, status: nextStatus } as any)
            .eq("id", invoiceId);
        }
      }

      // Mark selected credits as consumed
      for (const creditId of selectedCredits) {
        const cr = credits.find((c) => c.id === creditId);
        if (!cr) continue;
        if (cr.type === "payment") {
          await supabase
            .from("transactions")
            .update({ unapplied_amount: 0, status: "paid" } as any)
            .eq("id", cr.id);
        } else {
          await supabase
            .from("transactions")
            .update({ balance: 0, status: "applied" } as any)
            .eq("id", cr.id);
        }
      }

      // Optional email receipt via existing mock edge function
      if (!sendLater && email.trim()) {
        try {
          await supabase.functions.invoke("send-order-email", {
            body: {
              to: email.trim(),
              cc: ccEmail.trim() || undefined,
              bcc: bccEmail.trim() || undefined,
              subject: `Payment Receipt ${refNo}`,
              refNo,
              amount: amountReceived,
            },
          });
          await writeAuditLog(companyId, "emailed", "payment", paymentId, {
            to: email.trim(),
            ref_no: refNo,
          });
        } catch {
          // Non-fatal if edge function isn't deployed locally
        }
      }

      await writeAuditLog(companyId, "created", "payment", paymentId, {
        ref_no: refNo,
        customer: customerName,
        amount: amountReceived,
        applied: summary.amountToApply,
        unapplied: summary.amountToCredit,
      });

      qc.invalidateQueries({ queryKey: ["payment", companyId] });
      qc.invalidateQueries({ queryKey: ["invoices", companyId] });
      qc.invalidateQueries({ queryKey: ["invoice_detail"] });
      qc.invalidateQueries({ queryKey: ["customer-open-invoices", companyId, customerId] });
      qc.invalidateQueries({ queryKey: ["customer-credits", companyId, customerId] });
      qc.invalidateQueries({ queryKey: ["customer", customerId] });
      qc.invalidateQueries({ queryKey: ["customer_txns", customerId] });
      qc.invalidateQueries({ queryKey: ["dashboard", companyId] });
      qc.invalidateQueries({ queryKey: ["reports"] });
      qc.invalidateQueries({ queryKey: ["ph_tax_reports", companyId] });
      toast.success(`Payment ${refNo} saved`);
      if (closeAfter) {
        onSaved();
      } else {
        setAllocations({});
        setSelectedCredits(new Set());
        setAmountReceived(0);
        setReferenceNo("");
        setComment("");
      }
    } catch (err: any) {
      toast.error(err?.message ?? "Failed to save payment");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      {/* Top bar */}
      <div className="flex items-center justify-between border-b bg-card px-6 py-3">
        <div className="flex items-center gap-2">
          <History className="h-5 w-5 text-muted-foreground" />
          <h1 className="text-lg font-semibold">Receive Payment</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="rounded-[6px]" disabled={saving} onClick={() => void handleSave(false)}>
            Save
          </Button>
          <Button size="sm" className="rounded-[6px]" disabled={saving} onClick={() => void handleSave(true)}>
            Save and close
          </Button>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-[6px]" aria-label="Close" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Header area */}
      <div className="border-b bg-muted/30 px-6 py-5">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="grid flex-1 grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <Label className="text-xs text-muted-foreground">Customer</Label>
              <div className="mt-1">
                <CustomerSelect
                  value={customerId}
                  selectedLabel={customerName || undefined}
                  onChange={(id, c?: CustomerOption) => {
                    setCustomerId(id);
                    setCustomerName(c?.name ?? "");
                    setEmail((c as any)?.email ?? "");
                    setAllocations({});
                    setSelectedCredits(new Set());
                    setAmountReceived(0);
                    setPage(1);
                  }}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <Label className="text-xs text-muted-foreground">Email</Label>
                <button
                  type="button"
                  className="text-xs font-medium text-primary hover:underline"
                  onClick={() => setShowCcBcc((v) => !v)}
                >
                  Cc/Bcc
                </button>
              </div>
              <Input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email (Separate emails with a comma)"
                className="mt-1 h-9 rounded-[6px] bg-card"
              />
              {showCcBcc && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Input
                    value={ccEmail}
                    onChange={(e) => setCcEmail(e.target.value)}
                    placeholder="Cc"
                    className="h-8 rounded-[6px] bg-card text-xs"
                  />
                  <Input
                    value={bccEmail}
                    onChange={(e) => setBccEmail(e.target.value)}
                    placeholder="Bcc"
                    className="h-8 rounded-[6px] bg-card text-xs"
                  />
                </div>
              )}
              <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox checked={sendLater} onCheckedChange={(v) => setSendLater(!!v)} />
                Send later
              </label>
            </div>

            <div className="flex items-end pb-5">
              <Button
                type="button"
                variant="outline"
                className="rounded-[6px] border-teal text-teal hover:bg-teal/10"
                onClick={() => setFindDialogOpen(true)}
              >
                Find by invoice no.
              </Button>
            </div>
          </div>

          <div className="text-right">
            <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              AMOUNT RECEIVED
            </div>
            <div className="text-3xl font-bold tabular-nums">PHP{peso(amountReceived)}</div>
            {customerId && (
              <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                Customer balance PHP{peso(customerBalance)}
              </div>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-5">
          <div>
            <Label className="text-xs text-muted-foreground">Payment Date</Label>
            <Input
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              className="mt-1 h-9 rounded-[6px] bg-card"
            />
          </div>

          <div>
            <Label className="text-xs text-muted-foreground">Payment method</Label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="mt-1 h-9 w-full rounded-[6px] border bg-card px-3 text-sm"
            >
              <option value="">Choose payment method</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          <div>
            <Label className="text-xs text-muted-foreground">Reference no.</Label>
            <Input
              value={referenceNo}
              onChange={(e) => setReferenceNo(e.target.value)}
              placeholder="Cheque / transfer ref"
              className="mt-1 h-9 rounded-[6px] bg-card"
            />
          </div>

          <div>
            <Label className="text-xs text-muted-foreground">Deposit To</Label>
            <select
              value={depositAccount}
              onChange={(e) => setDepositAccount(e.target.value)}
              className="mt-1 h-9 w-full rounded-[6px] border bg-card px-3 text-sm"
            >
              {DEPOSIT_ACCOUNTS.map((acc) => (
                <option key={acc} value={acc}>
                  {acc}
                </option>
              ))}
            </select>
          </div>

          <div>
            <Label className="text-xs text-muted-foreground">Amount received</Label>
            <Input
              type="number"
              min="0"
              step="any"
              value={amountReceived || ""}
              placeholder="PHP0.00"
              onChange={(e) => handleAmountReceivedChange(e.target.value)}
              className="mt-1 h-9 rounded-[6px] bg-card text-right tabular-nums"
            />
          </div>
        </div>

        {paymentMethod === "Cheque" && (
          <div className="mt-3 grid grid-cols-1 gap-4 rounded-[6px] border bg-card p-3 md:grid-cols-3">
            <div>
              <Label className="text-xs text-muted-foreground">Cheque no.</Label>
              <Input
                value={chequeNo}
                onChange={(e) => setChequeNo(e.target.value)}
                className="mt-1 h-8 rounded-[6px]"
              />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Bank</Label>
              <Input
                value={chequeBank}
                onChange={(e) => setChequeBank(e.target.value)}
                className="mt-1 h-8 rounded-[6px]"
              />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Cheque date</Label>
              <Input
                type="date"
                value={chequeDate}
                onChange={(e) => setChequeDate(e.target.value)}
                className="mt-1 h-8 rounded-[6px]"
              />
            </div>
          </div>
        )}
      </div>

      {/* Outstanding Transactions */}
      <div className="flex-1 space-y-5 px-6 py-5">
        <div>
          <h2 className="mb-3 text-base font-semibold">Outstanding Transactions</h2>

          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={invSearch}
                onChange={(e) => {
                  setInvSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Find Invoice No."
                className="h-8 w-44 rounded-[6px]"
              />

              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="h-8 rounded-[6px] border-teal text-teal">
                    Filter ›
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-64 space-y-3 rounded-[10px] p-3" align="start">
                  <div>
                    <Label className="text-xs">From date</Label>
                    <Input type="date" value={filterFrom} onChange={(e) => setFilterFrom(e.target.value)} className="mt-1 h-8 text-xs" />
                  </div>
                  <div>
                    <Label className="text-xs">To date</Label>
                    <Input type="date" value={filterTo} onChange={(e) => setFilterTo(e.target.value)} className="mt-1 h-8 text-xs" />
                  </div>
                  <label className="flex items-center gap-2 text-xs">
                    <Checkbox checked={overdueOnly} onCheckedChange={(v) => setOverdueOnly(!!v)} />
                    Overdue only
                  </label>
                </PopoverContent>
              </Popover>

              <div className="flex items-center gap-1 text-xs">
                {(
                  [
                    ["all", "All"],
                    ["overdue", "Overdue"],
                    ["due_month", "Due this month"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setInvTab(key);
                      setPage(1);
                    }}
                    className={cn(
                      "rounded-[6px] px-2.5 py-1 font-medium",
                      invTab === key ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {totalPages > 1 && (
                <>
                  <button type="button" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
                    «
                  </button>
                  <span>
                    Page {safePage} of {totalPages}
                  </span>
                  <button type="button" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)}>
                    »
                  </button>
                </>
              )}
              <Settings className="h-4 w-4" />
            </div>
          </div>

          <div className="overflow-auto rounded-[6px] border bg-card">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b bg-surface text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <th className="w-10 px-3 py-2">
                    <Checkbox
                      checked={pageRows.length > 0 && pageRows.every((r) => (allocations[r.id] ?? 0) > 0)}
                      onCheckedChange={(v) => {
                        if (!v) {
                          setAllocations({});
                          setAmountReceived(0);
                        } else {
                          const next: Record<string, number> = {};
                          for (const r of pageRows) next[r.id] = r.open_balance;
                          setAllocations(next);
                          const sum = round2(Object.values(next).reduce((s, x) => s + x, 0));
                          setAmountReceived(Math.max(0, round2(sum - creditsAppliedAmount)));
                        }
                      }}
                    />
                  </th>
                  <th className="px-3 py-2">Description</th>
                  <th className="px-3 py-2">Due Date</th>
                  <th className="px-3 py-2 text-right">Original Amount</th>
                  <th className="px-3 py-2 text-right">Open Balance</th>
                  <th className="w-40 px-3 py-2 text-right">Payment</th>
                </tr>
              </thead>
              <tbody>
                {!customerId ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-muted-foreground">
                      Select a customer or click "Find by invoice no." to view outstanding transactions.
                    </td>
                  </tr>
                ) : openInvoicesQ.isLoading ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-muted-foreground">
                      Loading open transactions…
                    </td>
                  </tr>
                ) : openInvoicesQ.isError ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-destructive">
                      <p>Could not load open invoices.</p>
                      <Button size="sm" variant="outline" className="mt-2" onClick={() => void openInvoicesQ.refetch()}>
                        Retry
                      </Button>
                    </td>
                  </tr>
                ) : pageRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-muted-foreground">
                      No open invoices found for this customer.
                    </td>
                  </tr>
                ) : (
                  pageRows.map((inv, idx) => {
                    const paid = allocations[inv.id] ?? 0;
                    const checked = paid > 0;
                    const overdue = isInvoiceOverdue({
                      dueDate: inv.due_date,
                      openBalance: inv.open_balance,
                      todayIso: today,
                    });
                    const docLabel = inv.type === "journal_entry" ? "Journal Entry" : "Invoice";
                    return (
                      <tr key={inv.id} className={cn("border-b", idx % 2 === 1 ? "bg-zebra" : "bg-surface")}>
                        <td className="px-3 py-2">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(v) => handleToggleInvoice(inv, !!v)}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <span className="font-medium text-primary">
                            {docLabel} # {inv.ref_no}
                          </span>{" "}
                          <span className="text-muted-foreground">({fmtDate(inv.txn_date)})</span>
                          {overdue && (
                            <Badge variant="destructive" className="ml-2 text-[10px]">
                              Overdue
                            </Badge>
                          )}
                        </td>
                        <td className="px-3 py-2">{fmtDate(inv.due_date) || "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums">PHP{peso(inv.original_amount)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">PHP{peso(inv.open_balance)}</td>
                        <td className="px-3 py-2 text-right">
                          <Input
                            type="number"
                            min="0"
                            max={inv.open_balance}
                            step="any"
                            value={paid || ""}
                            onChange={(e) => handleEditPaymentCell(inv, e.target.value)}
                            className="h-8 rounded-[6px] text-right tabular-nums"
                          />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Credits section */}
        {credits.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-semibold">Credits</h3>
            <div className="overflow-auto rounded-[6px] border bg-card">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b bg-surface text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="w-10 px-3 py-2" />
                    <th className="px-3 py-2">Description</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2 text-right">Available Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {credits.map((cr) => (
                    <tr key={cr.id} className="border-b">
                      <td className="px-3 py-2">
                        <Checkbox
                          checked={selectedCredits.has(cr.id)}
                          onCheckedChange={(v) => {
                            const next = new Set(selectedCredits);
                            if (v) next.add(cr.id);
                            else next.delete(cr.id);
                            setSelectedCredits(next);
                          }}
                        />
                      </td>
                      <td className="px-3 py-2 font-medium">
                        {cr.type === "payment" ? "Unapplied Payment" : "Credit Memo"} # {cr.ref_no}
                      </td>
                      <td className="px-3 py-2">{fmtDate(cr.txn_date)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">PHP{peso(cr.available_credit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Warnings / Errors */}
        {summary.isUnderpaid && (
          <div className="rounded-[6px] border border-destructive/50 bg-destructive/10 px-4 py-2.5 text-sm font-medium text-destructive">
            Amount received + credits (₱{peso(summary.totalAvailable)}) is less than the sum of applied payments (₱{peso(summary.amountToApply)}).
          </div>
        )}

        {!summary.isUnderpaid && summary.amountToCredit > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-teal/40 bg-teal/5 px-4 py-2.5 text-sm">
            <span>₱{peso(summary.amountToCredit)} will be saved as customer credit (unapplied)</span>
            <label className="flex items-center gap-2 text-xs font-medium">
              <Switch checked={confirmUnappliedCredit} onCheckedChange={setConfirmUnappliedCredit} />
              Confirm save as credit
            </label>
          </div>
        )}

        {/* Footer */}
        <div className="grid grid-cols-1 gap-6 border-t pt-4 md:grid-cols-2">
          <div>
            <Label className="text-xs text-muted-foreground">Comment / Memo</Label>
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              className="mt-1 rounded-[6px]"
              placeholder="Optional payment notes..."
            />
          </div>
          <div className="ml-auto w-full max-w-xs space-y-2 rounded-[10px] border bg-card p-4 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Amount to apply</span>
              <span className="tabular-nums font-medium">₱{peso(summary.amountToApply)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Amount to credit</span>
              <span className="tabular-nums font-medium">₱{peso(summary.amountToCredit)}</span>
            </div>
            <div className="flex justify-between border-t pt-2 text-base font-bold">
              <span>Total</span>
              <span className="tabular-nums">₱{peso(summary.totalAvailable)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Find by invoice no. dialog */}
      <Dialog open={findDialogOpen} onOpenChange={setFindDialogOpen}>
        <DialogContent className="max-w-lg rounded-[10px]">
          <DialogHeader>
            <DialogTitle>Find by invoice no.</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                placeholder="Type invoice ref # (e.g. CHI-1921)..."
                className="pl-8 rounded-[6px]"
                autoFocus
              />
            </div>
            <div className="max-h-64 overflow-auto rounded-[6px] border">
              {findInvoiceQ.isLoading ? (
                <p className="p-4 text-center text-xs text-muted-foreground">Searching…</p>
              ) : (findInvoiceQ.data ?? []).length === 0 ? (
                <p className="p-4 text-center text-xs text-muted-foreground">
                  {findQuery.trim() ? "No matching open invoices found." : "Enter an invoice number to search."}
                </p>
              ) : (
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b bg-surface text-left text-muted-foreground">
                      <th className="px-3 py-2">Invoice #</th>
                      <th className="px-3 py-2">Customer</th>
                      <th className="px-3 py-2 text-right">Open Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(findInvoiceQ.data ?? []).map((inv: any) => (
                      <tr
                        key={inv.id}
                        className="cursor-pointer border-b hover:bg-muted/50"
                        onClick={() => {
                          setCustomerId(inv.party_id ?? "");
                          setCustomerName(inv.party_name ?? "");
                          setPreselectedInvoiceId(inv.id);
                          setFindDialogOpen(false);
                        }}
                      >
                        <td className="px-3 py-2 font-medium text-primary">{inv.ref_no}</td>
                        <td className="px-3 py-2">{inv.party_name ?? "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums">₱{peso(Number(inv.balance ?? 0))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
