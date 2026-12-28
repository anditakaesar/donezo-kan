import { useState, type FormEvent } from 'react';
import { Eye, LayoutList, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { BaseCustomFieldGroupEntity, BaseCustomFieldTemplate } from '../../types/board';
import type { MutableOpType, OpPayloadMap } from '../../types/sync';
import { positionAtBottom, sortByPosition } from '../../sync/position';
import { Modal } from '../ui/Primitives';

type EnqueueFn = <T extends MutableOpType>(type: T, payload: OpPayloadMap[T]) => Promise<unknown>;

export function BaseCustomFieldGroupsModal({
  open,
  onClose,
  baseGroups,
  canWrite,
  enqueueOp,
}: {
  open: boolean;
  onClose: () => void;
  baseGroups: BaseCustomFieldGroupEntity[];
  canWrite: boolean;
  enqueueOp: EnqueueFn;
}) {
  const ordered = sortByPosition(baseGroups);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [fieldsDraft, setFieldsDraft] = useState<BaseCustomFieldTemplate[]>([]);
  const [newFieldTitle, setNewFieldTitle] = useState('');
  const [newFieldFront, setNewFieldFront] = useState(false);

  function resetEditor() {
    setEditingId(null);
    setCreating(false);
    setNameDraft('');
    setFieldsDraft([]);
    setNewFieldTitle('');
    setNewFieldFront(false);
  }

  function startCreate() {
    setEditingId(null);
    setCreating(true);
    setNameDraft('');
    setFieldsDraft([]);
    setNewFieldTitle('');
    setNewFieldFront(false);
  }

  function startEdit(bg: BaseCustomFieldGroupEntity) {
    setCreating(false);
    setEditingId(bg.id);
    setNameDraft(bg.name);
    setFieldsDraft(bg.fields.map((f) => ({ ...f })));
    setNewFieldTitle('');
    setNewFieldFront(false);
  }

  function handleAddDraftField() {
    const trimmed = newFieldTitle.trim();
    if (!trimmed) return;
    setFieldsDraft((prev) => [...prev, { name: trimmed, showOnFrontOfCard: newFieldFront }]);
    setNewFieldTitle('');
    setNewFieldFront(false);
  }

  async function handleSaveForm(e: FormEvent) {
    e.preventDefault();
    const trimmedName = nameDraft.trim();
    if (!trimmedName) return;

    const cleanedFields = fieldsDraft
      .map((f) => ({ name: f.name.trim(), showOnFrontOfCard: f.showOnFrontOfCard }))
      .filter((f) => f.name.length > 0);

    if (editingId) {
      await enqueueOp('BASE_CUSTOM_FIELD_GROUP_UPDATED', {
        baseGroupId: editingId,
        name: trimmedName,
        fields: cleanedFields,
      });
    } else {
      await enqueueOp('BASE_CUSTOM_FIELD_GROUP_CREATED', {
        baseGroupId: crypto.randomUUID(),
        name: trimmedName,
        fields: cleanedFields,
        position: positionAtBottom(ordered[ordered.length - 1]?.position),
      });
    }
    resetEditor();
  }

  async function handleDelete(bg: BaseCustomFieldGroupEntity) {
    if (
      !window.confirm(
        `Delete base group template "${bg.name}"? Existing cards that already cloned it will keep their fields.`,
      )
    ) {
      return;
    }
    await enqueueOp('BASE_CUSTOM_FIELD_GROUP_DELETED', { baseGroupId: bg.id });
    if (editingId === bg.id) {
      resetEditor();
    }
  }

  const showForm = creating || editingId !== null;

  return (
    <Modal
      open={open}
      onClose={() => {
        resetEditor();
        onClose();
      }}
      title="Base Custom Field Groups"
      maxWidthClass="max-w-lg"
    >
      <div className="p-5 space-y-4">
        <p className="text-xs text-text-secondary">
          Create reusable templates for this board. Attaching a base group copies its fields onto
          the card so later template edits never alter existing cards.
        </p>

        {showForm ? (
          <form onSubmit={handleSaveForm} className="space-y-4 border border-border-light bg-surface-subtle p-4">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-text-primary">
                {editingId ? 'Edit Base Group' : 'New Base Group'}
              </h4>
              <button
                type="button"
                onClick={resetEditor}
                aria-label="Cancel editor"
                className="h-7 w-7 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-text-secondary">Template title</label>
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                placeholder="e.g. Progress Dates"
                maxLength={120}
                required
                autoFocus
                className="w-full h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary focus:border-brand-action focus:outline-none shadow-block-xs"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-text-secondary">
                Template fields ({fieldsDraft.length})
              </label>

              {fieldsDraft.length > 0 && (
                <div className="space-y-1.5">
                  {fieldsDraft.map((f, idx) => (
                    <div
                      key={idx}
                      className="flex items-center gap-2 border border-border-light bg-surface-modal px-2.5 py-1.5"
                    >
                      <input
                        type="text"
                        value={f.name}
                        maxLength={120}
                        onChange={(e) =>
                          setFieldsDraft((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)),
                          )
                        }
                        className="flex-1 h-7 border border-transparent focus:border-brand-action px-1.5 text-xs text-text-primary focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setFieldsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, showOnFrontOfCard: !item.showOnFrontOfCard }
                                : item,
                            ),
                          )
                        }
                        title="Toggle show on front of card"
                        className={`h-7 px-2 inline-flex items-center gap-1 border text-[11px] font-medium cursor-pointer ${
                          f.showOnFrontOfCard
                            ? 'border-brand-primary bg-teal-50 text-brand-primary'
                            : 'border-border-light bg-surface-subtle text-text-muted'
                        }`}
                      >
                        <Eye className="h-3 w-3" /> Front
                      </button>
                      <button
                        type="button"
                        onClick={() => setFieldsDraft((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label="Remove template field"
                        className="h-7 w-7 inline-flex items-center justify-center border border-red-200 bg-red-50 text-status-danger hover:bg-red-100 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  type="text"
                  value={newFieldTitle}
                  onChange={(e) => setNewFieldTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddDraftField();
                    }
                  }}
                  placeholder="Add field name..."
                  maxLength={120}
                  className="flex-1 min-w-[140px] h-8 border border-border-light bg-surface-modal px-2.5 text-xs text-text-primary focus:border-brand-action focus:outline-none"
                />
                <label className="h-8 inline-flex items-center gap-1.5 border border-border-light bg-surface-modal px-2.5 text-[11px] font-medium text-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newFieldFront}
                    onChange={(e) => setNewFieldFront(e.target.checked)}
                    className="h-3.5 w-3.5 accent-brand-primary"
                  />
                  Front
                </label>
                <button
                  type="button"
                  disabled={!newFieldTitle.trim()}
                  onClick={handleAddDraftField}
                  className="h-8 px-3 inline-flex items-center gap-1 border border-border-light bg-surface-modal hover:bg-surface-hover text-xs font-medium text-text-primary disabled:opacity-50 cursor-pointer shadow-block-xs"
                >
                  <Plus className="h-3.5 w-3.5" /> Add
                </button>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border-light">
              <button
                type="button"
                onClick={resetEditor}
                className="h-8 px-3.5 border border-border-light bg-surface-modal text-xs font-medium text-text-secondary hover:bg-surface-hover cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!nameDraft.trim()}
                className="h-8 px-4 bg-brand-primary border border-brand-primary-hover text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
              >
                {editingId ? 'Save template' : 'Create template'}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            {ordered.length === 0 ? (
              <div className="border border-dashed border-border-light bg-surface-subtle p-4 text-center text-xs text-text-muted">
                No base groups yet on this board.
              </div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {ordered.map((bg) => (
                  <div
                    key={bg.id}
                    className="flex items-start justify-between gap-3 border border-border-light bg-surface-subtle p-3 shadow-block-xs"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <LayoutList className="h-3.5 w-3.5 text-text-secondary shrink-0" />
                        <p className="text-xs font-semibold text-text-primary truncate">{bg.name}</p>
                      </div>
                      {bg.fields.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {bg.fields.map((f, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 border border-border-light bg-surface-modal px-2 py-0.5 text-[11px] text-text-secondary"
                            >
                              {f.name}
                              {f.showOnFrontOfCard && (
                                <Eye className="h-2.5 w-2.5 text-brand-primary" />
                              )}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-text-muted">No preset fields</p>
                      )}
                    </div>
                    {canWrite && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEdit(bg)}
                          aria-label={`Edit ${bg.name}`}
                          className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-modal hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(bg)}
                          aria-label={`Delete ${bg.name}`}
                          className="h-8 w-8 inline-flex items-center justify-center border border-red-200 bg-red-50 hover:bg-red-100 text-status-danger cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {canWrite && (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={startCreate}
                  className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-brand-primary border border-brand-primary-hover text-xs font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-xs"
                >
                  <Plus className="h-3.5 w-3.5" /> New base group
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
