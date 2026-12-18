'use client';

import { useState } from 'react';
import {
  Breadcrumbs,
  Button,
  Card,
  Checkbox,
  ConfirmationDialog,
  DataTable,
  Drawer,
  DropdownMenu,
  EmptyState,
  ErrorRetryState,
  FilterBar,
  ForbiddenState,
  FormField,
  LoadingState,
  MetricCard,
  Modal,
  PageHeader,
  SelectInput,
  StatusBadge,
  Tabs,
  TextArea,
  TextInput,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useTheme } from '../../hooks/useTheme';
import styles from '../workspace.module.css';

const SAMPLE_ROWS = [
  { id: 'INV-1001', customer: 'Apex Distribution LLC', status: 'APPROVED', amount: 14250 },
  { id: 'INV-1002', customer: 'Northstar Logistics', status: 'PENDING', amount: 6400 },
  { id: 'INV-1003', customer: 'Meridian Manufacturing', status: 'DRAFT', amount: 985 }
];

export default function DesignSystemShowcasePage() {
  const {
    theme,
    availableThemes,
    appearanceMode,
    resolvedColorMode,
    density,
    contrast,
    setTheme,
    setAppearanceMode,
    setDensity,
    setContrast
  } = useTheme();
  const { success, info } = useNotifications();

  const [activeTab, setActiveTab] = useState('themes');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [sampleText, setSampleText] = useState('');
  const [sampleErrorText, setSampleErrorText] = useState('bad@');
  const [agreeCheck, setAgreeCheck] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const filteredSampleRows = SAMPLE_ROWS.filter(
    (r) =>
      !searchQuery.trim() ||
      r.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
      r.customer.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className={styles.fieldStack}>
      <PageHeader
        breadcrumbs={<Breadcrumbs entityLabel="Design System & Themes" />}
        title="Design System, Theme Engine & Accessibility Gallery"
        subtitle="Token-driven custom CSS components supporting 10 themes, OS dark/light/system preference, high-contrast focus states, reduced motion, and keyboard navigation."
        statusBadge={
          <StatusBadge
            label={`${theme} · ${resolvedColorMode} · ${contrast}`}
            variant="info"
            showDot
          />
        }
        actions={
          <DropdownMenu
            label="Quick Preview"
            items={[
              {
                id: 'act-modal',
                label: 'Open Accessible Modal',
                onClick: () => setModalOpen(true)
              },
              { id: 'act-drawer', label: 'Open Record Drawer', onClick: () => setDrawerOpen(true) },
              {
                id: 'act-confirm',
                label: 'Preview Destructive Confirm',
                destructive: true,
                onClick: () => setConfirmOpen(true)
              }
            ]}
          />
        }
      />

      <Tabs
        activeTabId={activeTab}
        onSelectTab={setActiveTab}
        label="Design System Sections"
        tabs={[
          { id: 'themes', label: 'Themes & Accessibility', count: availableThemes.length },
          { id: 'controls', label: 'Buttons & Form Controls' },
          { id: 'tables', label: 'DataTable & Overlays', count: filteredSampleRows.length },
          { id: 'states', label: 'UI States & Feedback' }
        ]}
      />

      {activeTab === 'themes' ? (
        <Card
          title="10 Built-In Platform Themes & Resolution Controls"
          subtitle="Theme switching updates CSS custom properties immediately without reloading or modifying business logic."
        >
          <div className={styles.formGrid}>
            <FormField id="ds-mode" label="Appearance Mode">
              <SelectInput
                value={appearanceMode}
                onChange={(e) => setAppearanceMode(e.target.value)}
              >
                <option value="light">Light Variant</option>
                <option value="dark">Dark Variant</option>
                <option value="system">System Preference (OS)</option>
              </SelectInput>
            </FormField>

            <FormField id="ds-density" label="Information Density">
              <SelectInput value={density} onChange={(e) => setDensity(e.target.value)}>
                <option value="comfortable">Standard Enterprise</option>
                <option value="compact">Compact High-Density</option>
              </SelectInput>
            </FormField>

            <FormField id="ds-contrast" label="Accessibility Contrast">
              <SelectInput value={contrast} onChange={(e) => setContrast(e.target.value)}>
                <option value="standard">Standard Contrast (WCAG AA)</option>
                <option value="high">High-Contrast Borders & Focus</option>
              </SelectInput>
            </FormField>
          </div>

          <div className={styles.formGrid}>
            {availableThemes.map((item) => {
              const isSelected = item.id === theme;
              return (
                <MetricCard
                  key={item.id}
                  label={item.id}
                  value={item.name}
                  hint={item.description}
                  badge={
                    <Button
                      variant={isSelected ? 'primary' : 'secondary'}
                      size="sm"
                      onClick={() => {
                        setTheme(item.id);
                        success('Theme activated', `${item.name} applied across workspace tokens.`);
                      }}
                    >
                      {isSelected ? 'Active' : 'Activate'}
                    </Button>
                  }
                />
              );
            })}
          </div>
        </Card>
      ) : null}

      {activeTab === 'controls' ? (
        <div className={styles.fieldStack}>
          <Card title="Button Hierarchy & Interactive States">
            <div className={styles.inlineRow}>
              <Button
                variant="primary"
                onClick={() => info('Primary Action', 'Primary button clicked')}
              >
                Primary Action
              </Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="ghost">Tertiary / Ghost</Button>
              <Button variant="danger">Danger Outline</Button>
              <Button variant="dangerSolid">Destructive Action</Button>
              <Button variant="primary" loading>
                Processing
              </Button>
              <Button variant="secondary" disabled>
                Disabled
              </Button>
            </div>
          </Card>

          <Card title="Accessible Form Controls & Field Validation States">
            <div className={styles.formGrid}>
              <FormField
                id="ds-input-default"
                label="Standard Input"
                required
                hint="Uses explicit htmlFor labels and accessible focus rings."
              >
                <TextInput
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                  placeholder="Enter vendor or SKU code..."
                />
              </FormField>

              <FormField
                id="ds-input-error"
                label="Validation Error State"
                required
                error="Enter a valid work email address."
              >
                <TextInput
                  value={sampleErrorText}
                  onChange={(e) => setSampleErrorText(e.target.value)}
                />
              </FormField>

              <FormField
                id="ds-input-warning"
                label="Fiscal Warning State"
                warning="Selected period approaches month-end close."
              >
                <TextInput value="FY2026-P11" onChange={() => {}} />
              </FormField>

              <FormField id="ds-input-readonly" label="Read-Only Ledger Reference">
                <TextInput value="JE-2026-000842" readOnly />
              </FormField>
            </div>

            <FormField id="ds-notes" label="Structured Transaction Notes">
              <TextArea placeholder="Enter audit justification notes..." />
            </FormField>

            <Checkbox
              id="ds-agree"
              label="Confirm keyboard focus & label association compliance"
              checked={agreeCheck}
              onChange={(e) => setAgreeCheck(e.target.checked)}
            />
          </Card>
        </div>
      ) : null}

      {activeTab === 'tables' ? (
        <div className={styles.fieldStack}>
          <FilterBar
            searchId="ds-table-search"
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search invoices by ID or customer..."
            hasActiveFilters={Boolean(searchQuery)}
            onResetFilters={() => setSearchQuery('')}
            actions={
              <div className={styles.inlineRow}>
                <Button variant="secondary" onClick={() => setDrawerOpen(true)}>
                  Open Drawer
                </Button>
                <Button variant="primary" onClick={() => setModalOpen(true)}>
                  Open Modal
                </Button>
                <Button variant="danger" onClick={() => setConfirmOpen(true)}>
                  Destructive Dialog
                </Button>
              </div>
            }
          />

          <DataTable
            caption="Design system interactive invoice dataset"
            rows={filteredSampleRows}
            selectable
            selectedIds={selectedIds}
            onSelectionChange={setSelectedIds}
            bulkActions={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => success('Bulk preview', `Processed ${selectedIds.length} row(s).`)}
              >
                Export Selected
              </Button>
            }
            columns={[
              { key: 'id', label: 'Document ID', sortable: true },
              { key: 'customer', label: 'Counterparty', sortable: true },
              {
                key: 'status',
                label: 'Workflow State',
                sortable: true,
                render: (row) => (
                  <StatusBadge
                    label={row.status}
                    variant={
                      row.status === 'APPROVED'
                        ? 'success'
                        : row.status === 'PENDING'
                          ? 'warning'
                          : 'neutral'
                    }
                  />
                )
              },
              {
                key: 'amount',
                label: 'Amount (PKR)',
                align: 'right',
                sortable: true,
                render: (row) => `Rs ${row.amount.toLocaleString()}`
              }
            ]}
          />
        </div>
      ) : null}

      {activeTab === 'states' ? (
        <div className={styles.fieldStack}>
          <ValidationSummary
            message="Validation summary banner example highlighting recoverable field errors."
            details={[
              { field: 'currency', message: 'Must be a valid 3-letter ISO currency code.' }
            ]}
          />
          <LoadingState title="Skeleton Loading State Example" />
          <EmptyState
            title="Empty Dataset Pattern"
            description="Communicates what is missing and provides a primary recovery CTA."
            primaryAction={<Button variant="primary">Create First Entry</Button>}
          />
          <ForbiddenState requiredPermission="finance.journal.approve" />
          <ErrorRetryState
            title="Recoverable Network / API Error Example"
            error={{
              code: 'SERVICE_UNAVAILABLE',
              message: 'Backend API timeout.',
              requestId: 'req_demo_123'
            }}
            onRetry={() => info('Retry triggered', 'Error recovery callback invoked.')}
          />
        </div>
      ) : null}

      <Modal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Accessible Modal Dialog"
        subtitle="Captures and restores focus cleanly upon Escape or close."
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Close
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setModalOpen(false);
                success('Modal action completed', 'Focus restored to triggering control.');
              }}
            >
              Confirm
            </Button>
          </>
        }
      >
        <p className={styles.mutedCopy}>
          Press Escape or click the backdrop to verify focus management and reduced-motion rules.
        </p>
      </Modal>

      <Drawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Contextual Side Drawer"
        subtitle="Retains underlying workspace context during record inspection."
        footer={
          <Button variant="primary" onClick={() => setDrawerOpen(false)}>
            Done Inspecting
          </Button>
        }
      >
        <p className={styles.mutedCopy}>
          Drawers use restrained directional motion tokens and collapse transitions automatically
          when prefers-reduced-motion is active.
        </p>
      </Drawer>

      <ConfirmationDialog
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          info('Confirmation acknowledged', 'Destructive action dialog completed cleanly.');
        }}
        destructive
        title="Reverse Posted Journal Entry"
        message="Are you sure you want to create a reversal transaction for this financial posting?"
        consequence="Posted ledger entries cannot be deleted; an offsetting audit reversal will be recorded."
        confirmLabel="Review Reversal"
      />
    </div>
  );
}
