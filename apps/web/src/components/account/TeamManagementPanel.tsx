'use client';

import { LoaderCircle, Mail, RefreshCw, Trash2, UserPlus, Users } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';
import { ApiError, apiJson } from '../../lib/api';
import { formatAccountDate } from '../../lib/account-locale';
import type { Invitation } from '../../lib/invitations-api';

interface OrgMember {
  userId: string;
  email: string;
  name: string;
  role: string;
  status: string;
}

interface InviteResponse {
  invitationId?: string;
  role: string;
  membership: { status: 'active' | 'pending'; change: 'created' | 'unchanged' };
  delivery: { status: 'sent' } | { status: 'failed'; reason?: string };
}

type SimpleRole = 'member' | 'admin';

const ADMIN_ROLES = new Set([
  'org_owner',
  'org_admin',
  'planner_admin',
  'client_admin',
  'platform_admin',
]);

const inputClass =
  'h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none transition placeholder:text-muted focus:border-primary focus:ring-2 focus:ring-primary/20';

function isAdminRole(role: string): boolean {
  return ADMIN_ROLES.has(role);
}

function memberRoleForOrg(orgType: string): string {
  switch (orgType) {
    case 'media_partner':
      return 'inventory_manager';
    case 'brand':
      return 'client_viewer';
    default:
      return 'planner';
  }
}

function adminRoleForActor(actorRole: string): string {
  if (actorRole === 'planner_admin') return 'planner_admin';
  if (actorRole === 'client_admin') return 'client_admin';
  return 'org_admin';
}

function canManageRole(actorRole: string, targetRole: string): boolean {
  if (actorRole === 'org_owner') return true;
  if (actorRole === 'org_admin') return targetRole !== 'org_owner' && targetRole !== 'platform_admin';
  if (actorRole === 'planner_admin') return targetRole === 'planner' || targetRole === 'planner_admin';
  if (actorRole === 'client_admin') return targetRole === 'client_viewer' || targetRole === 'client_admin';
  return false;
}

function roleBadgeLabel(role: string, fr: boolean): string {
  if (role === 'org_owner') return fr ? 'Admin · Propriétaire' : 'Admin · Owner';
  if (isAdminRole(role)) return 'Admin';
  if (role === 'field_operator') return fr ? 'Membre · Terrain' : 'Member · Field ops';
  return fr ? 'Membre' : 'Member';
}

export function TeamManagementPanel() {
  const { activeOrganization, profile } = useAuth();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const orgId = activeOrganization?.organizationId ?? '';
  const orgType = activeOrganization?.type ?? 'agency';
  const actorRole = activeOrganization?.role ?? '';

  const [members, setMembers] = useState<OrgMember[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [simpleRole, setSimpleRole] = useState<SimpleRole>('member');

  const orgHeaders = useCallback(
    () => ({ 'X-Org-Id': orgId }),
    [orgId],
  );

  const load = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    setError('');
    try {
      const [memberRows, inviteRes] = await Promise.all([
        apiJson<OrgMember[]>(`/api/orgs/${orgId}/members`, { headers: orgHeaders() }),
        apiJson<{ items: Invitation[] }>(`/api/orgs/${orgId}/invitations`, {
          headers: orgHeaders(),
        }),
      ]);
      setMembers(memberRows);
      setInvitations(inviteRes.items);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : fr
            ? 'Impossible de charger l’équipe.'
            : 'Could not load team members.',
      );
    } finally {
      setLoading(false);
    }
  }, [orgId, orgHeaders, fr]);

  useEffect(() => {
    void load();
  }, [load]);

  const ownerCount = members.filter((m) => m.role === 'org_owner').length;
  const openInvitations = invitations.filter((i) => i.status === 'pending' || i.status === 'expired');

  const resolveAssignedRole = (choice: SimpleRole) =>
    choice === 'admin' ? adminRoleForActor(actorRole) : memberRoleForOrg(orgType);

  const sendInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (!orgId || busyKey) return;
    setBusyKey('invite');
    setNotice('');
    setError('');
    try {
      const assignedRole = resolveAssignedRole(simpleRole);
      const res = await apiJson<InviteResponse>(`/api/orgs/${orgId}/invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...orgHeaders() },
        body: JSON.stringify({
          email: email.trim(),
          ...(name.trim() ? { name: name.trim() } : {}),
          role: assignedRole,
          locale: fr ? 'fr' : 'en',
        }),
      });
      setEmail('');
      setName('');
      setSimpleRole('member');
      if (res.delivery.status === 'sent') {
        setNotice(
          res.membership.status === 'active'
            ? fr
              ? 'Cette personne fait déjà partie de l’équipe. Un code de connexion a été envoyé.'
              : 'This person is already a team member. A fresh sign-in code was sent.'
            : fr
              ? 'Invitation envoyée.'
              : 'Invitation sent.',
        );
      } else {
        setNotice(
          fr
            ? 'Invitation enregistrée, mais l’email n’a pas pu être envoyé. Utilisez Renvoyer ci-dessous.'
            : 'Invitation saved, but email delivery failed. Use Resend below to retry.',
        );
      }
      await load();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : fr
            ? 'Impossible d’envoyer l’invitation.'
            : 'Could not send the invitation.',
      );
    } finally {
      setBusyKey('');
    }
  };

  const changeRole = async (member: OrgMember, next: SimpleRole) => {
    if (!orgId || busyKey) return;
    const nextRole = resolveAssignedRole(next);
    if (member.role === nextRole) return;
    setBusyKey(`role:${member.userId}`);
    setNotice('');
    setError('');
    try {
      await apiJson(`/api/orgs/${orgId}/memberships/${member.userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...orgHeaders() },
        body: JSON.stringify({ role: nextRole }),
      });
      setNotice(
        fr
          ? `Rôle mis à jour pour ${member.name || member.email}.`
          : `Updated role for ${member.name || member.email}.`,
      );
      await load();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : fr
            ? 'Impossible de modifier le rôle.'
            : 'Could not update role.',
      );
    } finally {
      setBusyKey('');
    }
  };

  const removeMember = async (member: OrgMember) => {
    if (!orgId || busyKey) return;
    const label = member.name || member.email;
    const confirmed = window.confirm(
      fr
        ? `Retirer ${label} de ${activeOrganization?.name ?? 'cette organisation'} ?`
        : `Remove ${label} from ${activeOrganization?.name ?? 'this organization'}?`,
    );
    if (!confirmed) return;
    setBusyKey(`remove:${member.userId}`);
    setNotice('');
    setError('');
    try {
      await apiJson(`/api/orgs/${orgId}/memberships/${member.userId}`, {
        method: 'DELETE',
        headers: orgHeaders(),
      });
      setNotice(fr ? `${label} a été retiré de l’équipe.` : `Removed ${label} from the team.`);
      await load();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : fr
            ? 'Impossible de retirer ce membre.'
            : 'Could not remove member.',
      );
    } finally {
      setBusyKey('');
    }
  };

  const handleInvitationAction = async (invite: Invitation, action: 'resend' | 'revoke') => {
    if (!orgId || busyKey) return;
    if (
      action === 'revoke' &&
      !window.confirm(
        fr
          ? `Révoquer l’invitation envoyée à ${invite.email} ?`
          : `Revoke the invitation for ${invite.email}?`,
      )
    ) {
      return;
    }
    setBusyKey(`${action}:${invite.id}`);
    setNotice('');
    setError('');
    try {
      const updated = await apiJson<Invitation>(
        `/api/orgs/${orgId}/invitations/${invite.id}/${action}`,
        { method: 'POST', headers: orgHeaders() },
      );
      if (action === 'revoke') {
        setNotice(fr ? 'Invitation révoquée.' : 'Invitation revoked.');
      } else {
        setNotice(
          updated.delivery === 'sent'
            ? fr
              ? 'Invitation renvoyée ; valable sept jours.'
              : 'Invitation resent; valid for seven days.'
            : fr
              ? 'Invitation renouvelée, mais l’envoi de l’email a échoué.'
              : 'Invitation renewed, but email delivery failed.',
        );
      }
      await load();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : fr
            ? 'Impossible de mettre à jour l’invitation.'
            : 'Could not update invitation.',
      );
    } finally {
      setBusyKey('');
    }
  };

  if (!activeOrganization) return null;

  return (
    <div className="space-y-8">
      {notice && (
        <p role="status" className="rounded-lg bg-success/10 px-3 py-2.5 text-sm text-success">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-error/10 px-3 py-2.5 text-sm text-error">
          {error}
        </p>
      )}

      <form
        onSubmit={(e) => void sendInvite(e)}
        className="rounded-xl border border-border bg-surface p-5"
      >
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <UserPlus className="h-5 w-5 text-primary" />
          {fr ? 'Inviter un collègue' : 'Invite a teammate'}
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="teamInviteEmail" className="mb-1.5 block text-sm font-semibold">
              {fr ? 'Email' : 'Email'}
            </label>
            <input
              id="teamInviteEmail"
              type="email"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="colleague@company.com"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="teamInviteName" className="mb-1.5 block text-sm font-semibold">
              {fr ? 'Nom (facultatif)' : 'Name (optional)'}
            </label>
            <input
              id="teamInviteName"
              type="text"
              maxLength={160}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={fr ? 'Ada Obi' : 'Ada Obi'}
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="teamInviteRole" className="mb-1.5 block text-sm font-semibold">
              {fr ? 'Rôle' : 'Role'}
            </label>
            <select
              id="teamInviteRole"
              value={simpleRole}
              onChange={(e) => setSimpleRole(e.target.value as SimpleRole)}
              className={inputClass}
            >
              <option value="member">{fr ? 'Membre' : 'Member'}</option>
              <option value="admin">Admin</option>
            </select>
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 text-muted">
          {simpleRole === 'admin'
            ? fr
              ? 'Accès complet à l’espace, plus la gestion de l’équipe (inviter, changer les rôles, retirer) et des paramètres de l’organisation.'
              : 'Full workspace access, plus inviting teammates, changing roles, and editing organization settings.'
            : fr
              ? 'Accès complet aux outils quotidiens de votre organisation, sans gestion d’équipe ni paramètres d’organisation.'
              : 'Full day-to-day workspace access, without team management or organization settings.'}
        </p>
        <div className="mt-4">
          <button
            type="submit"
            disabled={busyKey === 'invite'}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover disabled:opacity-60"
          >
            {busyKey === 'invite' && <LoaderCircle className="h-4 w-4 animate-spin" />}
            {busyKey === 'invite'
              ? fr
                ? 'Envoi…'
                : 'Sending…'
              : fr
                ? 'Envoyer l’invitation'
                : 'Send invitation'}
          </button>
        </div>
      </form>

      <section>
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Users className="h-5 w-5 text-primary" />
            {fr ? 'Membres actifs' : 'Active members'}
            {!loading && (
              <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-muted">
                {members.length}
              </span>
            )}
          </h2>
          <button
            type="button"
            disabled={loading || Boolean(busyKey)}
            onClick={() => void load()}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold text-muted transition hover:bg-surface hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {fr ? 'Actualiser' : 'Refresh'}
          </button>
        </div>

        {loading ? (
          <p className="mt-4 text-sm text-muted">{fr ? 'Chargement…' : 'Loading…'}</p>
        ) : members.length === 0 ? (
          <p className="mt-4 text-sm text-muted">
            {fr ? 'Aucun membre actif.' : 'No active members.'}
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface-2">
            {members.map((member) => {
              const isSelf = member.userId === profile?.id;
              const isLastOwner = member.role === 'org_owner' && ownerCount <= 1;
              const manageable = !isSelf && !isLastOwner && canManageRole(actorRole, member.role);
              const memberIsAdmin = isAdminRole(member.role);
              const rowBusy =
                busyKey === `role:${member.userId}` || busyKey === `remove:${member.userId}`;
              return (
                <li
                  key={member.userId}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
                      <span className="truncate">{member.name || member.email}</span>
                      {isSelf && (
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">
                          {fr ? 'Vous' : 'You'}
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted">{member.email}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {manageable ? (
                      <>
                        <select
                          aria-label={
                            fr
                              ? `Rôle de ${member.name || member.email}`
                              : `Role for ${member.name || member.email}`
                          }
                          value={memberIsAdmin ? 'admin' : 'member'}
                          disabled={Boolean(busyKey)}
                          onChange={(e) => void changeRole(member, e.target.value as SimpleRole)}
                          className="h-10 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50"
                        >
                          <option value="member">{fr ? 'Membre' : 'Member'}</option>
                          <option value="admin">Admin</option>
                        </select>
                        <button
                          type="button"
                          disabled={Boolean(busyKey)}
                          onClick={() => void removeMember(member)}
                          aria-label={
                            fr
                              ? `Retirer ${member.name || member.email}`
                              : `Remove ${member.name || member.email}`
                          }
                          className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-error/40 px-3 text-xs font-semibold text-error transition hover:bg-error/10 disabled:opacity-50"
                        >
                          {rowBusy ? (
                            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                          {fr ? 'Retirer' : 'Remove'}
                        </button>
                      </>
                    ) : (
                      <span className="rounded-full border border-border bg-surface px-3 py-1 text-xs font-semibold text-muted">
                        {roleBadgeLabel(member.role, fr)}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Mail className="h-5 w-5 text-primary" />
          {fr ? 'Invitations en attente' : 'Pending invitations'}
          {!loading && (
            <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-muted">
              {openInvitations.length}
            </span>
          )}
        </h2>
        {loading ? (
          <p className="mt-4 text-sm text-muted">{fr ? 'Chargement…' : 'Loading…'}</p>
        ) : openInvitations.length === 0 ? (
          <p className="mt-4 text-sm text-muted">
            {fr ? 'Aucune invitation en attente.' : 'No pending invitations.'}
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface-2">
            {openInvitations.map((invite) => {
              const manageable = canManageRole(actorRole, invite.role);
              return (
                <li
                  key={invite.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
                      <span className="truncate">{invite.name || invite.email}</span>
                      <span className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs font-semibold text-muted">
                        {roleBadgeLabel(invite.role, fr)}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          invite.status === 'expired'
                            ? 'bg-error/10 text-error'
                            : 'bg-warning/10 text-warning'
                        }`}
                      >
                        {invite.status === 'expired'
                          ? fr
                            ? 'Expirée'
                            : 'Expired'
                          : fr
                            ? 'En attente'
                            : 'Pending'}
                      </span>
                      {invite.delivery === 'failed' && (
                        <span className="rounded-full bg-error/10 px-2.5 py-0.5 text-xs font-semibold text-error">
                          {fr ? 'Échec email' : 'Email failed'}
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {invite.name ? `${invite.email} · ` : ''}
                      {fr ? 'Expire le ' : 'Expires '}
                      {formatAccountDate(invite.expiresAt, locale, profile?.timezone)}
                    </p>
                  </div>
                  {manageable && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void handleInvitationAction(invite, 'resend')}
                        className="min-h-10 rounded-lg border border-border px-3 text-xs font-semibold text-foreground transition hover:bg-surface disabled:opacity-50"
                      >
                        {busyKey === `resend:${invite.id}`
                          ? fr
                            ? 'Envoi…'
                            : 'Sending…'
                          : fr
                            ? 'Renvoyer'
                            : 'Resend'}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => void handleInvitationAction(invite, 'revoke')}
                        className="min-h-10 rounded-lg px-3 text-xs font-semibold text-error transition hover:bg-error/10 disabled:opacity-50"
                      >
                        {fr ? 'Révoquer' : 'Revoke'}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
