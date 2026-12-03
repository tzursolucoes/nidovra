BEGIN;

-- FAM-02/03. O dono lê somente os dados necessários do provedor. O runtime executa a
-- consulta vinculada à identidade autenticada e não recebe acesso ao schema gerenciado.
CREATE FUNCTION public.listar_integrantes_familia(familia uuid, solicitante text)
RETURNS TABLE(id uuid, "authUserId" text, role text, "displayName" text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Bancos locais sem o provedor ainda podem consultar os vínculos da família.
  IF to_regclass('neon_auth."user"') IS NULL THEN
    RETURN QUERY
      SELECT m.id, m.auth_user_id, m.role, NULL::text
      FROM public.households h
      JOIN public.memberships actor ON actor.household_id = h.id AND actor.auth_user_id = solicitante AND actor.status = 'active'
      JOIN public.memberships m ON m.household_id = h.id AND m.status = 'active'
      WHERE h.id = familia AND h.status = 'active'
      ORDER BY m.role, m.id;
    RETURN;
  END IF;

  RETURN QUERY
    SELECT m.id, m.auth_user_id, m.role, NULLIF(left(btrim(u.name, E' \t\r\n'), 120), '')
    FROM public.households h
    JOIN public.memberships actor ON actor.household_id = h.id AND actor.auth_user_id = solicitante AND actor.status = 'active'
    JOIN public.memberships m ON m.household_id = h.id AND m.status = 'active'
    LEFT JOIN neon_auth."user" u ON u.id = CASE
      WHEN m.auth_user_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN m.auth_user_id::uuid
    END
    WHERE h.id = familia AND h.status = 'active'
    ORDER BY m.role, m.id;
END;
$$;

REVOKE ALL ON FUNCTION public.listar_integrantes_familia(uuid, text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nidovra_app') THEN
    GRANT EXECUTE ON FUNCTION public.listar_integrantes_familia(uuid, text) TO nidovra_app;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.listar_integrantes_familia(uuid, text) IS
  'Lista vínculos ativos de uma família ativa para solicitante com vínculo ativo. Entrega só o nome de exibição do cadastro externo, quando disponível. FAM-02 e FAM-03.';

COMMIT;
