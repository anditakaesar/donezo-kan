import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ChevronLeft,
  Eye,
  GripVertical,
  LayoutList,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BaseCustomFieldTemplate,
  CustomFieldEntity,
  CustomFieldGroupEntity,
} from '../../types/board';
import type { MutableOpType, OpPayloadMap } from '../../types/sync';
import { computeInsertPosition, positionAtBottom, sortByPosition } from '../../sync/position';

type EnqueueFn = <T extends MutableOpType>(type: T, payload: OpPayloadMap[T]) => Promise<unknown>;

type PopoverView = 'closed' | 'menu' | 'addField' | 'editField' | 'editGroup';

function BlockySwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex items-center gap-2.5 text-left cursor-pointer group"
    >
      <span
        className={`relative inline-flex h-5 w-9 shrink-0 items-center border transition-colors ${
          checked
            ? 'bg-brand-primary border-brand-primary-hover'
            : 'bg-slate-200 border-border-light'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 bg-white border border-black/15 transition-transform ${
            checked ? 'translate-x-4' : 'translate-x-0.5'
          }`}
        />
      </span>
      <span className="text-xs font-medium text-text-primary">{label}</span>
    </button>
  );
}

function CustomFieldValueInput({
  field,
  canWrite,
  onCommit,
}: {
  field: CustomFieldEntity;
  canWrite: boolean;
  onCommit: (field: CustomFieldEntity, nextValue: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(field.value);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(field.value);
    }
  }, [field.value, focused]);

  async function commit() {
    setFocused(false);
    if (draft === field.value) return;
    await onCommit(field, draft);
  }

  return (
    <div className="space-y-1 min-w-0">
      <div className="flex items-center justify-between gap-1.5">
        <label
          htmlFor={`cf-val-${field.id}`}
          className="text-[11px] font-medium text-text-muted truncate"
          title={field.name}
        >
          {field.name}
        </label>
        {field.showOnFrontOfCard && (
          <span
            title="Shown on front of card when non-empty"
            className="inline-flex items-center text-text-muted shrink-0"
          >
            <Eye className="h-3 w-3" />
          </span>
        )}
      </div>
      {canWrite ? (
        <input
          id={`cf-val-${field.id}`}
          type="text"
          value={draft}
          maxLength={2000}
          placeholder="Add value..."
          onFocus={() => setFocused(true)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            }
            if (e.key === 'Escape') {
              setDraft(field.value);
              setFocused(false);
              e.currentTarget.blur();
            }
          }}
          className="w-full h-9 border border-border-light bg-surface-subtle hover:bg-surface-hover focus:bg-surface-modal focus:border-brand-action px-3 text-xs font-medium text-text-primary placeholder:text-text-muted/70 focus:outline-none transition-colors shadow-block-xs"
        />
      ) : (
        <div className="w-full min-h-9 flex items-center border border-border-light bg-surface-subtle px-3 py-1.5 text-xs font-medium text-text-primary break-words">
          {field.value.trim() ? field.value : <span className="text-text-muted">—</span>}
        </div>
      )}
    </div>
  );
}

function SortableCustomFieldGroupBlock({
  group,
  fields,
  canWrite,
  canDrag,
  onAddField,
  onUpdateField,
  onDeleteField,
  onRenameGroup,
  onDeleteGroup,
  onSaveAsBaseGroup,
}: {
  group: CustomFieldGroupEntity;
  fields: CustomFieldEntity[];
  canWrite: boolean;
  canDrag: boolean;
  onAddField: (groupId: string, name: string, showOnFrontOfCard: boolean) => Promise<unknown>;
  onUpdateField: (
    fieldId: string,
    patch: { name?: string; value?: string; showOnFrontOfCard?: boolean },
  ) => Promise<unknown>;
  onDeleteField: (fieldId: string) => Promise<unknown>;
  onRenameGroup: (groupId: string, name: string) => Promise<unknown>;
  onDeleteGroup: (groupId: string) => Promise<unknown>;
  onSaveAsBaseGroup?: (name: string, fields: BaseCustomFieldTemplate[]) => Promise<unknown>;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `cfGroup:${group.id}`,
    disabled: !canWrite || !canDrag,
    data: { type: 'customFieldGroup', group },
  });

  const [view, setView] = useState<PopoverView>('closed');
  const [search, setSearch] = useState('');
  const [newFieldName, setNewFieldName] = useState('');
  const [newFieldShowFront, setNewFieldShowFront] = useState(false);

  const [editingField, setEditingField] = useState<CustomFieldEntity | null>(null);
  const [editFieldName, setEditFieldName] = useState('');
  const [editFieldShowFront, setEditFieldShowFront] = useState(false);

  const [editGroupName, setEditGroupName] = useState(group.name);
  const [savedNotice, setSavedNotice] = useState(false);

  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setEditGroupName(group.name);
  }, [group.name]);

  useEffect(() => {
    if (view === 'closed') return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setView('closed');
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [view]);

  const filteredFields = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return fields;
    return fields.filter((f) => f.name.toLowerCase().includes(q));
  }, [fields, search]);

  async function handleCreateField(e: FormEvent) {
    e.preventDefault();
    const trimmed = newFieldName.trim();
    if (!trimmed) return;
    await onAddField(group.id, trimmed, newFieldShowFront);
    setNewFieldName('');
    setNewFieldShowFront(false);
    setView('closed');
  }

  async function handleSaveEditField(e: FormEvent) {
    e.preventDefault();
    if (!editingField) return;
    const trimmed = editFieldName.trim();
    if (!trimmed) return;
    const patch: { name?: string; showOnFrontOfCard?: boolean } = {};
    if (trimmed !== editingField.name) patch.name = trimmed;
    if (editFieldShowFront !== editingField.showOnFrontOfCard) {
      patch.showOnFrontOfCard = editFieldShowFront;
    }
    if (Object.keys(patch).length > 0) {
      await onUpdateField(editingField.id, patch);
    }
    setEditingField(null);
    setView('menu');
  }

  async function handleSaveEditGroup(e: FormEvent) {
    e.preventDefault();
    const trimmed = editGroupName.trim();
    if (!trimmed) return;
    if (trimmed !== group.name) {
      await onRenameGroup(group.id, trimmed);
    }
    setView('closed');
  }

  async function handleSaveTemplate() {
    if (!onSaveAsBaseGroup) return;
    await onSaveAsBaseGroup(
      group.name,
      fields.map((f) => ({ name: f.name, showOnFrontOfCard: f.showOnFrontOfCard })),
    );
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2000);
  }

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`space-y-2.5 ${
        isDragging ? 'opacity-60 border-2 border-dashed border-slate-400 bg-surface-subtle p-2.5' : ''
      }`}
    >
      {/* Group Header */}
      <div className="relative flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {canWrite && canDrag && (
            <button
              type="button"
              {...attributes}
              {...listeners}
              aria-label={`Reorder custom field group ${group.name}`}
              className="h-7 w-5 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-grab active:cursor-grabbing shrink-0"
            >
              <GripVertical className="h-3.5 w-3.5" />
            </button>
          )}
          <LayoutList className="h-4 w-4 text-text-secondary shrink-0" />
          <h3 className="text-sm font-semibold text-text-primary truncate">{group.name}</h3>
        </div>

        {canWrite && (
          <div className="relative shrink-0" ref={popoverRef}>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setEditingField(null);
                setView((v) => (v === 'closed' ? 'menu' : 'closed'));
              }}
              aria-label={`Manage custom field group ${group.name}`}
              title="Manage custom field group"
              className="h-7 w-7 inline-flex items-center justify-center border border-border-light bg-surface-subtle hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer shadow-block-xs"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>

            {view !== 'closed' && (
              <div className="absolute right-0 top-full mt-1.5 w-64 bg-surface-modal border border-border-light shadow-block-lg p-3 z-30 space-y-2.5">
                {/* Popover Header */}
                <div className="flex items-center justify-between border-b border-border-light pb-2">
                  <div className="flex items-center gap-1 min-w-0">
                    {view !== 'menu' && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingField(null);
                          setView('menu');
                        }}
                        aria-label="Back"
                        className="h-6 w-6 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <p className="text-xs font-semibold text-text-primary truncate">
                      {view === 'menu'
                        ? 'Custom Field Group'
                        : view === 'addField'
                          ? 'Add Custom Field'
                          : view === 'editField'
                            ? 'Edit Custom Field'
                            : 'Edit Group'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setView('closed')}
                    aria-label="Close popover"
                    className="h-6 w-6 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* MENU VIEW */}
                {view === 'menu' && (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search custom fields..."
                        autoFocus
                        className="w-full h-8 border border-border-light bg-surface-modal pl-8 pr-2.5 text-xs text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none"
                      />
                    </div>

                    {filteredFields.length > 0 && (
                      <div className="max-h-36 overflow-y-auto space-y-1 border-b border-border-light pb-2">
                        {filteredFields.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => {
                              setEditingField(f);
                              setEditFieldName(f.name);
                              setEditFieldShowFront(f.showOnFrontOfCard);
                              setView('editField');
                            }}
                            className="w-full h-8 flex items-center justify-between gap-2 px-2 text-xs text-text-primary hover:bg-surface-hover cursor-pointer"
                          >
                            <span className="truncate">{f.name}</span>
                            <span className="inline-flex items-center gap-1 text-text-muted shrink-0">
                              {f.showOnFrontOfCard && <Eye className="h-3 w-3 text-brand-primary" />}
                              <Pencil className="h-3 w-3" />
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => {
                          setNewFieldName('');
                          setNewFieldShowFront(false);
                          setView('addField');
                        }}
                        className="w-full h-8 flex items-center gap-2 px-2 text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5 text-text-secondary" /> Add custom field
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditGroupName(group.name);
                          setView('editGroup');
                        }}
                        className="w-full h-8 flex items-center gap-2 px-2 text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5 text-text-secondary" /> Edit group
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!window.confirm(`Delete custom field group "${group.name}"?`)) return;
                          setView('closed');
                          void onDeleteGroup(group.id);
                        }}
                        className="w-full h-8 flex items-center gap-2 px-2 text-xs font-medium text-status-danger hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete group
                      </button>
                    </div>
                  </div>
                )}

                {/* ADD CUSTOM FIELD VIEW */}
                {view === 'addField' && (
                  <form onSubmit={handleCreateField} className="space-y-3">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-text-secondary">
                        Title
                      </label>
                      <input
                        type="text"
                        value={newFieldName}
                        onChange={(e) => setNewFieldName(e.target.value)}
                        placeholder="e.g. Role"
                        maxLength={120}
                        required
                        autoFocus
                        className="w-full h-8 border border-brand-action bg-surface-modal px-2.5 text-xs text-text-primary focus:outline-none"
                      />
                    </div>
                    <BlockySwitch
                      checked={newFieldShowFront}
                      onChange={setNewFieldShowFront}
                      label="Show on front of card"
                    />
                    <button
                      type="submit"
                      disabled={!newFieldName.trim()}
                      className="w-full h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                    >
                      Add custom field
                    </button>
                  </form>
                )}

                {/* EDIT CUSTOM FIELD VIEW */}
                {view === 'editField' && editingField && (
                  <form onSubmit={handleSaveEditField} className="space-y-3">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-text-secondary">
                        Title
                      </label>
                      <input
                        type="text"
                        value={editFieldName}
                        onChange={(e) => setEditFieldName(e.target.value)}
                        maxLength={120}
                        required
                        autoFocus
                        className="w-full h-8 border border-brand-action bg-surface-modal px-2.5 text-xs text-text-primary focus:outline-none"
                      />
                    </div>
                    <BlockySwitch
                      checked={editFieldShowFront}
                      onChange={setEditFieldShowFront}
                      label="Show on front of card"
                    />
                    <div className="flex items-center gap-1.5">
                      <button
                        type="submit"
                        disabled={!editFieldName.trim()}
                        className="flex-1 h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!window.confirm(`Delete field "${editingField.name}"?`)) return;
                          const fid = editingField.id;
                          setEditingField(null);
                          setView('menu');
                          void onDeleteField(fid);
                        }}
                        className="h-8 px-2.5 inline-flex items-center justify-center border border-red-200 bg-red-50 text-xs font-medium text-status-danger hover:bg-red-100 cursor-pointer"
                      >
                        Delete
                      </button>
                    </div>
                  </form>
                )}

                {/* EDIT GROUP VIEW */}
                {view === 'editGroup' && (
                  <form onSubmit={handleSaveEditGroup} className="space-y-2.5">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-text-secondary">
                        Group title
                      </label>
                      <input
                        type="text"
                        value={editGroupName}
                        onChange={(e) => setEditGroupName(e.target.value)}
                        maxLength={120}
                        required
                        autoFocus
                        className="w-full h-8 border border-brand-action bg-surface-modal px-2.5 text-xs text-text-primary focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={!editGroupName.trim()}
                      className="w-full h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                    >
                      Save title
                    </button>
                    {onSaveAsBaseGroup && (
                      <div className="pt-2 border-t border-border-light space-y-1">
                        <button
                          type="button"
                          onClick={() => void handleSaveTemplate()}
                          className="w-full h-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle hover:bg-surface-hover text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                        >
                          {savedNotice ? 'Saved as base group!' : 'Save as base group template'}
                        </button>
                        <p className="text-[10px] text-text-muted">
                          Copies this group&apos;s fields into a reusable board template.
                        </p>
                      </div>
                    )}
                  </form>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Inline 2-column field grid */}
      {fields.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {fields.map((field) => (
            <CustomFieldValueInput
              key={field.id}
              field={field}
              canWrite={canWrite}
              onCommit={(target, nextValue) => onUpdateField(target.id, { value: nextValue })}
            />
          ))}
        </div>
      ) : canWrite ? (
        <p className="text-[11px] text-text-muted">
          No fields yet — click the pencil icon to add a custom field.
        </p>
      ) : null}
    </div>
  );
}

export function CardCustomFieldsSection({
  groups,
  fields,
  canWrite,
  readOnly = false,
  enqueueOp,
}: {
  groups: CustomFieldGroupEntity[];
  fields: CustomFieldEntity[];
  canWrite: boolean;
  readOnly?: boolean;
  enqueueOp?: EnqueueFn;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  const orderedGroups = useMemo(() => sortByPosition(groups), [groups]);
  const fieldsByGroupId = useMemo(() => {
    const map = new Map<string, CustomFieldEntity[]>();
    for (const f of fields) {
      const arr = map.get(f.groupId);
      if (arr) {
        arr.push(f);
      } else {
        map.set(f.groupId, [f]);
      }
    }
    for (const [gid, arr] of map.entries()) {
      map.set(gid, sortByPosition(arr));
    }
    return map;
  }, [fields]);

  const effectiveCanWrite = !readOnly && canWrite && Boolean(enqueueOp);

  if (orderedGroups.length === 0) {
    return null;
  }

  async function handleGroupDragEnd(ev: DragEndEvent) {
    if (!effectiveCanWrite || !enqueueOp || !ev.over || ev.active.id === ev.over.id) return;
    const activeId = String(ev.active.id);
    const overId = String(ev.over.id);
    if (!activeId.startsWith('cfGroup:') || !overId.startsWith('cfGroup:')) return;

    const draggedId = activeId.slice('cfGroup:'.length);
    const targetId = overId.slice('cfGroup:'.length);
    const oldIndex = orderedGroups.findIndex((g) => g.id === draggedId);
    const newIndex = orderedGroups.findIndex((g) => g.id === targetId);
    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

    const remaining = orderedGroups.filter((g) => g.id !== draggedId);
    const nextPos = computeInsertPosition(remaining, newIndex);
    await enqueueOp('CUSTOM_FIELD_GROUP_MOVED', { groupId: draggedId, position: nextPos });
  }

  return (
    <section className="space-y-5">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={(ev) => void handleGroupDragEnd(ev)}
      >
        <SortableContext
          items={orderedGroups.map((g) => `cfGroup:${g.id}`)}
          strategy={verticalListSortingStrategy}
        >
          {orderedGroups.map((group) => {
            const groupFields = fieldsByGroupId.get(group.id) ?? [];
            return (
              <SortableCustomFieldGroupBlock
                key={group.id}
                group={group}
                fields={groupFields}
                canWrite={effectiveCanWrite}
                canDrag={orderedGroups.length > 1}
                onAddField={async (groupId, name, showOnFrontOfCard) => {
                  if (!enqueueOp) return;
                  const siblings = fieldsByGroupId.get(groupId) ?? [];
                  await enqueueOp('CUSTOM_FIELD_CREATED', {
                    fieldId: crypto.randomUUID(),
                    groupId,
                    name,
                    value: '',
                    showOnFrontOfCard,
                    position: positionAtBottom(siblings[siblings.length - 1]?.position),
                  });
                }}
                onUpdateField={async (fieldId, patch) => {
                  if (!enqueueOp) return;
                  await enqueueOp('CUSTOM_FIELD_UPDATED', { fieldId, ...patch });
                }}
                onDeleteField={async (fieldId) => {
                  if (!enqueueOp) return;
                  await enqueueOp('CUSTOM_FIELD_DELETED', { fieldId });
                }}
                onRenameGroup={async (groupId, name) => {
                  if (!enqueueOp) return;
                  await enqueueOp('CUSTOM_FIELD_GROUP_UPDATED', { groupId, name });
                }}
                onDeleteGroup={async (groupId) => {
                  if (!enqueueOp) return;
                  await enqueueOp('CUSTOM_FIELD_GROUP_DELETED', { groupId });
                }}
                onSaveAsBaseGroup={
                  enqueueOp
                    ? async (name, templateFields) => {
                        await enqueueOp('BASE_CUSTOM_FIELD_GROUP_CREATED', {
                          baseGroupId: crypto.randomUUID(),
                          name,
                          fields: templateFields,
                        });
                      }
                    : undefined
                }
              />
            );
          })}
        </SortableContext>
      </DndContext>
    </section>
  );
}
