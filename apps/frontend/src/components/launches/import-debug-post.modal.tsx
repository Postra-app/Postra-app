'use client';

import { FC, useCallback, useMemo, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useIntegrationList } from '@gitroom/frontend/components/launches/helpers/use.integration.list';
import { useSWRConfig } from 'swr';
import clsx from 'clsx';

interface DebugPostData {
  type: string;
  date: string;
  shortLink: boolean;
  tags: Array<{ value: string; label: string }>;
  posts: Array<{
    integration: { id: string };
    group: string;
    settings: { __type: string; [key: string]: any };
    value: Array<{
      content: string;
      image: Array<{ id: string; path: string; alt?: string; thumbnail?: string }>;
      delay: number;
    }>;
  }>;
  _debug: {
    providerIdentifier: string;
    providerName: string;
    state: string;
    error: string | null;
    errors: Array<{
      message: string;
      platform: string;
      body: string;
      createdAt: string;
    }>;
    originalGroup: string;
    originalPublishDate: string;
    exportedAt: string;
  };
}

export const ImportDebugPostModal: FC<{ close: () => void }> = ({ close }) => {
  const fetch = useFetch();
  const toaster = useToaster();
  const t = useT();
  const [jsonInput, setJsonInput] = useState('');
  const [parsed, setParsed] = useState<DebugPostData | null>(null);
  const [parseError, setParseError] = useState('');
  const [selectedIntegrationId, setSelectedIntegrationId] = useState('');
  const [importing, setImporting] = useState(false);
  const { data: integrations } = useIntegrationList();
  const { mutate } = useSWRConfig();

  const handleJsonChange = useCallback((value: string) => {
    setJsonInput(value);
    setParseError('');
    setParsed(null);
    setSelectedIntegrationId('');

    if (!value.trim()) return;

    try {
      const data = JSON.parse(value);
      if (!data.posts || !data._debug?.providerIdentifier) {
        setParseError('Invalid debug JSON format. Missing posts or _debug data.');
        return;
      }
      setParsed(data);
    } catch {
      setParseError('Invalid JSON');
    }
  }, []);

  const matchingIntegrations = useMemo((): any[] => {
    if (!parsed || !integrations?.length) return [];
    return integrations.filter(
      (i: any) => i.identifier === parsed._debug.providerIdentifier
    );
  }, [parsed, integrations]);

  const handleImport = useCallback(async () => {
    if (!parsed || !selectedIntegrationId) return;

    setImporting(true);
    try {
      const { _debug, ...payload } = parsed;
      const importPayload = {
        ...payload,
        type: 'draft',
        date: new Date().toISOString(),
        tags: [] as { value: string; label: string }[],
        // `group` is dropped on purpose. The debug export carries the original
        // group id, and POST /posts treats a known group as "replace this" —
        // it soft-deletes every post in it and writes the new ones. Importing
        // an export back into the org it came from would therefore overwrite
        // the post being investigated, rather than making the draft copy the
        // button promises.
        posts: payload.posts.map(({ group: _group, ...post }) => ({
          ...post,
          integration: { id: selectedIntegrationId },
        })),
      };

      // customFetch does not throw on 4xx, so without this a rejected import
      // still reported "imported successfully" and closed the modal.
      const res = await fetch('/posts', {
        method: 'POST',
        body: JSON.stringify(importPayload),
      });

      if (!res.ok) {
        throw new Error(`Import rejected with ${res.status}`);
      }

      await mutate(
        (key: string) =>
          typeof key === 'string' &&
          (key.startsWith('/posts-') || key.startsWith('/posts-list-')),
        undefined,
        { revalidate: true }
      );

      toaster.show(
        t('debug_post_imported', 'Post imported as draft successfully'),
        'success'
      );
      close();
    } catch {
      toaster.show(
        t('debug_post_import_failed', 'Failed to import post'),
        'warning'
      );
    } finally {
      setImporting(false);
    }
  }, [parsed, selectedIntegrationId, fetch, toaster, t, close, mutate]);

  return (
    <div className="flex flex-col gap-[16px] min-w-[500px] phone:min-w-0">
      <textarea
        className="w-full h-[200px] p-[12px] rounded-[8px] bg-input border border-tableBorder text-textColor font-mono text-[13px] resize-y"
        placeholder={t(
          'paste_debug_json',
          'Paste the debug JSON copied from a failed post...'
        )}
        value={jsonInput}
        onChange={(e) => handleJsonChange(e.target.value)}
      />

      {parseError && (
        <div className="text-red-500 text-[13px]">{parseError}</div>
      )}

      {parsed && (
        <div className="flex flex-col gap-[12px]">
          <div className="flex flex-col gap-[8px] p-[12px] rounded-[8px] bg-input border border-tableBorder">
            <div className="text-[13px] font-semibold text-textColor">
              {t('debug_info', 'Debug Info')}
            </div>
            <div className="text-[12px] text-textColor/70 flex flex-col gap-[4px] min-w-0 break-all">
              <div>
                <span className="font-medium">
                  {t('provider', 'Provider')}:
                </span>{' '}
                {parsed._debug.providerIdentifier} ({parsed._debug.providerName})
              </div>
              <div>
                <span className="font-medium">
                  {t('state', 'State')}:
                </span>{' '}
                <span className={parsed._debug.state === 'ERROR' ? 'text-red-500' : ''}>
                  {parsed._debug.state}
                </span>
              </div>
              {parsed._debug.error && (
                <div>
                  <span className="font-medium">
                    {t('error', 'Error')}:
                  </span>{' '}
                  <span className="text-red-400">{parsed._debug.error}</span>
                </div>
              )}
              {parsed._debug.errors?.length > 0 && (
                <div className="mt-[4px]">
                  <span className="font-medium">
                    {t('error_details', 'Error Details')}:
                  </span>
                  <div className="mt-[4px] max-h-[100px] overflow-y-auto bg-newBgColor p-[8px] rounded-[4px] text-[11px] font-mono break-all whitespace-pre-wrap">
                    {parsed._debug.errors.map((err, i) => (
                      <div key={i} className="mb-[4px]">
                        [{err.platform}] {err.message}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <span className="font-medium">
                  {t('original_date', 'Original Date')}:
                </span>{' '}
                {new Date(parsed._debug.originalPublishDate).toLocaleString()}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-[8px]">
            <div
              id="import-debug-integration-label"
              className="text-[13px] font-semibold text-textColor"
            >
              {t('select_local_integration', 'Select Local Integration')}
              <span className="text-[12px] font-normal text-textColor/60 ml-[8px]">
                ({parsed._debug.providerIdentifier})
              </span>
            </div>

            {matchingIntegrations.length === 0 ? (
              <div className="text-[13px] text-red-400">
                {t(
                  'no_matching_integrations',
                  'No {{provider}} integrations found. Add one first.',
                  { provider: parsed._debug.providerIdentifier, interpolation: { escapeValue: false } }
                )}
              </div>
            ) : (
              /* A radio group, not a list of divs with onClick. Measured in the
                 live DOM on production: the whole modal offered exactly two
                 interactive elements — the close button and "Import as Draft" —
                 and the channel rows were neither. Since the button stays
                 disabled until a channel is picked, somebody using a keyboard
                 reached a control that could never unlock. Same
                 defect as the three divs that used to be the announcement
                 colour picker, in the control that gates the only
                 action this modal has. */
              <div
                role="radiogroup"
                aria-labelledby="import-debug-integration-label"
                className="flex flex-col gap-[6px]"
              >
                {matchingIntegrations.map((integration) => (
                  <button
                    key={integration.id}
                    type="button"
                    role="radio"
                    aria-checked={selectedIntegrationId === integration.id}
                    className={clsx(
                      'flex items-center gap-[10px] p-[10px] rounded-[8px] border cursor-pointer transition-all text-start w-full',
                      selectedIntegrationId === integration.id
                        ? 'border-forth bg-forth/10'
                        : 'border-tableBorder hover:border-textColor/30'
                    )}
                    onClick={() => setSelectedIntegrationId(integration.id)}
                  >
                    <img
                      src={integration.picture || '/no-picture.jpg'}
                      className="w-[24px] h-[24px] rounded-[6px]"
                      alt={integration.name}
                    />
                    <div className="text-[13px] text-textColor">
                      {integration.name}
                    </div>
                    <img
                      src={`/icons/platforms/${integration.identifier}.png`}
                      className="w-[14px] h-[14px] rounded-[4px] ml-auto"
                      alt={integration.identifier}
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          <Button
            onClick={handleImport}
            loading={importing}
            disabled={!selectedIntegrationId}
            className="rounded-[4px]"
          >
            {t('import_as_draft', 'Import as Draft')}
          </Button>
        </div>
      )}
    </div>
  );
};
