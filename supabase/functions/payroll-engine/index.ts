// FORCE DEPLOY TIMESTAMP 12345
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.0";
import { PayrollContext, Rubric } from "./engine/PayrollContext.ts";
import { PayrollEngine } from "./engine/PayrollEngine.ts";
import { EmployerTaxesCalculator, LaborConfig } from "./legal/EmployerTaxesCalculator.ts";
import { formatPeriodStartDate, validateAllLegalTables } from "./legal/LegalTableValidator.ts";
import { shouldSkipFutureAdmission, calculateWorkingDays } from "./engine/ContractAdmissionFilter.ts";
import { round2, sumMoney, subtractMoney } from "./utils/money.ts";
import {
  isVacationCrossingMonth,
  calculateVacationDaysInMonth,
  formatDate,
  getDaysInMonth,
} from "./engine/VacationOverlapCalculator.ts";
import {
  validatePeriodStatusForCalculation,
  buildAtomicPayrollPayload,
  type RawCalculatedPayslip,
} from "./engine/AtomicPersistence.ts";
import {
  aggregateCompanyBases,
  calculateConsolidatedEmployerTaxes,
  type ExistingPayslipBase,
} from "./engine/CompanyTaxesAggregator.ts";
import {
  resolveRubricIncidence,
  isRubricEligibleForCalculation,
  type RubricContext,
} from "./engine/RubricModelV2.ts";
import {
  isDeductionEligibleForPeriod,
  calculateDeductionAmount,
} from "./engine/DeductionEligibility.ts";
import {
  evaluateIRRFDependents,
  type DependentInput,
} from "./engine/DependentsEligibility.ts";
import {
  calculateThirteenthAvos,
  calculateThirteenthValues,
} from "./engine/ThirteenthSalaryCalculator.ts";

export const ENGINE_VERSION = '2.1.0';

const TRUSTED_ORIGINS = [
  'https://couplerh.com.br',
  'https://app.couplerh.com.br',
  'http://localhost:5173',
  'http://localhost:3000',
];

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? '';
  const isAllowed = TRUSTED_ORIGINS.includes(origin) || origin.endsWith('.vercel.app');
  return {
    'Access-Control-Allow-Origin': isAllowed && origin ? origin : TRUSTED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
}

// BUG R3 fix: Traduz valores de calculation_form/calculation_type entre os formatos
// da tela (inglês: FIXED, HOURS, DAYS) e do motor (português: FIXO, HORAS, DIAS)
function normalizeCalcForm(value: string): string {
  const map: Record<string, string> = {
    'FIXED': 'FIXO',
    'HOURS': 'HORAS',
    'DAYS': 'DIAS',
    'PERCENTAGE_OF_BASE': 'PERCENTUAL',
    'PERCENTAGE': 'PERCENTUAL',
    'REFERENCE_TABLE': 'AUTOMATICA',
    'FORMULA': 'FORMULA',
    'MANUAL': 'MANUAL',
    // Valores já no formato do motor
    'FIXO': 'FIXO',
    'HORAS': 'HORAS',
    'DIAS': 'DIAS',
    'PERCENTUAL': 'PERCENTUAL',
    'AUTOMATICA': 'AUTOMATICA',
    'BASE': 'BASE',
    'REFERENCIA': 'REFERENCIA',
    'QUANTIDADE_X_VALOR': 'QUANTIDADE_X_VALOR',
  };
  return map[value] || value;
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  const debugLogs: any[] = [];
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // 0.1 Autenticação Mandatória (T8)
    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "Unauthorized: Cabeçalho de autorização ausente" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    
    if (!supabaseUrl || !supabaseKey) {
      throw new Error("Missing Supabase Environment Variables");
    }

    // Valida token JWT do usuário
    const userClient = createClient(supabaseUrl, supabaseAnonKey || supabaseKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const token = authHeader.replace(/^Bearer\s+/i, '');
    const { data: { user }, error: authError } = await userClient.auth.getUser(token);

    if (authError || !user) {
      return new Response(
        JSON.stringify({ error: "Unauthorized: Sessão inválida ou expirada" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let period_id: string | null = null;
    let supabase: any = null;

    const body = await req.json();
    period_id = body.period_id;
    const contract_id_filter = body.contract_id; // Optional: run for a specific contract

    if (!period_id) throw new Error("period_id is required");
    
    supabase = createClient(supabaseUrl, supabaseKey);

    // 1. Busca a competência (Período de Folha)
    const { data: period, error: periodError } = await supabase
      .from('payroll_periods')
      .select('*')
      .eq('id', period_id)
      .single();

    if (periodError || !period) throw new Error("Period not found");

    // Bloqueio de Deprecação: Impede cálculos de 13º salário no motor legado
    if (['13TH', 'THIRTEENTH_1', 'THIRTEENTH_2', 'THIRTEENTH_SINGLE', 'THIRTEENTH_COMPLEMENTARY'].includes(period.type)) {
      return new Response(
        JSON.stringify({
          error: "DEPRECATED_LEGACY_ENGINE: O cálculo de 13º Salário na Edge Function legada foi bloqueado por motivos de conformidade legal (Súmulas 347 e 45 do TST, médias de variáveis e prevenção de bitributação de FGTS). Utilize a API REST v2.0 oficial (/api/v1/payroll/calculate) com o motor payrollCalculationService.",
          code: "LEGACY_THIRTEENTH_DISABLED"
        }),
        { status: 410, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 0.2 Autorização / RBAC por Tenant (T8)
    const { data: tenantUser, error: tuError } = await supabase
      .from('tenant_users')
      .select('role')
      .eq('tenant_id', period.tenant_id)
      .eq('user_id', user.id)
      .single();

    const allowedRoles = ['system_admin', 'tenant_admin', 'dp_analyst'];
    if (tuError || !tenantUser || !allowedRoles.includes(tenantUser.role)) {
      return new Response(
        JSON.stringify({ error: "Forbidden: Usuário sem permissão para calcular folha nesta empresa" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 0.3 Validação de Status e Trava de Concorrência (T9)
    const statusValidation = validatePeriodStatusForCalculation(period.status);
    if (!statusValidation.canCalculate) {
      return new Response(
        JSON.stringify({ error: statusValidation.error }),
        { status: statusValidation.httpStatus || 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Trava de Concorrência atômica: atualiza status para CALCULATING
    const { data: lockUpdated, error: lockError } = await supabase
      .from('payroll_periods')
      .update({ status: 'CALCULATING' })
      .eq('id', period_id)
      .neq('status', 'CALCULATING')
      .neq('status', 'CLOSED')
      .select('id, status');

    if (lockError || !lockUpdated || lockUpdated.length === 0) {
      return new Response(
        JSON.stringify({ error: "Cálculo concorrente detectado: o período de folha já está sendo processado." }),
        { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // 0.4 Buscar Feriados
    const startDate = `${period.year}-${String(period.month).padStart(2, '0')}-01`;
    const lastDayOfMonth = new Date(period.year, period.month, 0).getDate();
    const endDate = `${period.year}-${String(period.month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;
    
    const { data: dbHolidays, error: hError } = await supabase
      .from('holidays')
      .select('date')
      .eq('status', 'ACTIVE')
      .gte('date', startDate)
      .lte('date', endDate);
      
    const holidaysSet = new Set((dbHolidays || []).map((h: any) => h.date));

    const tenant_id = period.tenant_id;
    const company_id = period.company_id;

    if (!company_id) throw new Error("A competência não possui uma empresa associada. O cálculo deve ser por empresa.");

    let queryContracts = supabase
      .from('employment_contracts')
      .select('id, worker_id, company_id, base_salary, status, admission_date, receives_advance, allow_cumulative_hazard_allowances, contract_type, is_apprentice, work_schedules(weekly_hours, divisor), contract_types(name, has_inss, has_fgts), workers(id, person_id)')
      .eq('tenant_id', tenant_id)
      .eq('company_id', company_id)
      .eq('status', 'ACTIVE');
      
    if (contract_id_filter) {
      queryContracts = queryContracts.eq('id', contract_id_filter);
    } else if (period.type === 'VACATION') {
      // T15: Se for processamento em lote de férias, pega contratos com férias que cruzam este mês
      const { data: vacPeriods } = await supabase
        .from('vacation_vesting_periods')
        .select('contract_id, vacation_requests!inner(start_date, end_date, status)')
        .eq('tenant_id', tenant_id);
      
      const validContractIds = (vacPeriods || [])
        .filter((vp: any) => vp.vacation_requests?.some((req: any) => {
          return isVacationCrossingMonth(req.start_date, req.end_date, period.year, period.month);
        }))
        .map((vp: any) => vp.contract_id);
        
      if (validContractIds.length > 0) {
        queryContracts = queryContracts.in('id', validContractIds);
      } else {
        // Se nenhum contrato tiver férias no mês, força a não retornar nada para não processar indevidamente
        queryContracts = queryContracts.eq('id', '00000000-0000-0000-0000-000000000000');
      }
    }

    const { data: contracts, error: contractsError } = await queryContracts;
      
    if (contractsError) throw contractsError;

    // T25: Extrair IDs dos contratos e pessoas selecionadas para filtrar as buscas e evitar carregar o tenant inteiro
    const contractIds = (contracts || []).map((c: any) => c.id);
    const personIds = Array.from(
      new Set(
        (contracts || [])
          .map((c: any) => c.workers?.person_id)
          .filter(Boolean)
      )
    );

    // 3. Busca Rubricas e Matriz de Incidências por Contexto (Modelo v2)
    const { data: dbRubrics, error: rubricsError } = await supabase
      .from('payroll_rubrics')
      .select('*')
      .eq('tenant_id', tenant_id)
      .neq('is_active', false);
      
    if (rubricsError) throw rubricsError;

    const { data: dbIncidences } = await supabase
      .from('rubric_incidences')
      .select('*')
      .eq('tenant_id', tenant_id);

    // Busca Configurações Trabalhistas e Regimes Tributários das Empresas do Tenant (T19)
    const { data: companies } = await supabase
      .from('companies')
      .select('id, labor_config, tax_regime, simples_anexo, is_cprb_exempted')
      .eq('tenant_id', tenant_id);

    // 3.1 Busca Benefícios Ativos (filtrados pelos contratos do período)
    let employeeBenefits: any[] = [];
    if (contractIds.length > 0) {
      const { data: benefits } = await supabase
        .from('employee_benefits')
        .select(`
          contract_id,
          custom_discount_value,
          benefits_catalog (
            id,
            name,
            discount_type,
            default_discount_value,
            rubric_id
          )
        `)
        .eq('tenant_id', tenant_id)
        .eq('status', 'ACTIVE')
        .in('contract_id', contractIds);
      employeeBenefits = benefits || [];
    }

    // 3.2 Busca Eventos Variáveis da Competência
    const { data: variableEvents } = await supabase
      .from('payroll_variable_events')
      .select('*')
      .eq('tenant_id', tenant_id)
      .eq('period_id', period_id);

    // 3.3 Busca Descontos Fixos (filtrados pelos contratos do período)
    let employeeDeductions: any[] = [];
    if (contractIds.length > 0) {
      const { data: deductions } = await supabase
        .from('employee_deductions')
        .select('*, payroll_rubrics (id, code, name, type)')
        .eq('tenant_id', tenant_id)
        .in('contract_id', contractIds);
      employeeDeductions = deductions || [];
    }

    // 3.4 Busca Adicionais e Proventos Fixos (filtrados pelos contratos do período)
    let employeeFixedEvents: any[] = [];
    if (contractIds.length > 0) {
      const { data: fixedEvents } = await supabase
        .from('employee_fixed_events')
        .select('*, payroll_rubrics (id, code, name, type)')
        .eq('tenant_id', tenant_id)
        .in('contract_id', contractIds);
      employeeFixedEvents = fixedEvents || [];
    }

    // 3.4.2 Busca Dependentes (filtrados pelas pessoas dos contratos do período)
    let allDependents: any[] = [];
    if (personIds.length > 0) {
      const { data: deps } = await supabase
        .from('dependents')
        .select('id, person_id, full_name, cpf, birth_date, relationship, is_irrf_dependent, is_family_allowance_dependent')
        .eq('tenant_id', tenant_id)
        .eq('is_irrf_dependent', true)
        .in('person_id', personIds);
      allDependents = deps || [];
    }

    // 3.4.1 Busca Versão de Parâmetros Legais Ativa para a Competência (T7: sem toISOString)
    const periodStartDate = formatPeriodStartDate(period.year, period.month);
    
    // Busca versão vigente na data de início da competência
    const { data: activeVersions, error: lvError } = await supabase
      .from('legal_versions')
      .select('id, version_name, valid_from, valid_to')
      .lte('valid_from', periodStartDate)
      .or(`valid_to.gte.${periodStartDate},valid_to.is.null`)
      .order('valid_from', { ascending: false })
      .limit(1);

    if (lvError || !activeVersions || activeVersions.length === 0) {
      throw new Error(`Nenhuma versão de parâmetros legais (legal_versions) vigente encontrada para a competência ${period.month}/${period.year} (início em ${periodStartDate}).`);
    }

    const activeVersion = activeVersions[0];
    const activeVersionId = activeVersion.id;

    const { data: inssData, error: inssError } = await supabase
      .from('inss_parameters')
      .select('*')
      .eq('version_id', activeVersionId)
      .order('bracket_number');

    const { data: irrfData, error: irrfError } = await supabase
      .from('irrf_parameters')
      .select('*')
      .eq('version_id', activeVersionId)
      .order('bracket_number');

    const { data: generalData, error: genError } = await supabase
      .from('general_legal_parameters')
      .select('*')
      .eq('version_id', activeVersionId)
      .limit(1);

    const inss_parameters = inssData || [];
    const irrf_parameters = irrfData || [];
    const general_legal_parameters = (generalData && generalData.length > 0) ? generalData[0] : null;

    // T7: Validação estrita de integridade das tabelas legais
    validateAllLegalTables({
      version: activeVersion,
      inssBrackets: inss_parameters,
      irrfBrackets: irrf_parameters,
      generalParams: general_legal_parameters,
      periodMonth: period.month,
      periodYear: period.year
    });

    // Mapeamento e resolução de incidências contextuais da rubrica (§6 Modelo v2)
    const rubricContext: RubricContext =
      period.type === 'VACATION' ? 'VACATION' :
      (period.type === '13TH' || period.type === 'THIRTEENTH_1' || period.type === 'THIRTEENTH_2') ? 'THIRTEENTH' :
      period.type === 'TERMINATION' ? 'TERMINATION' : 'MONTHLY';

    const activeDbRubrics = (dbRubrics || []).filter((r: any) =>
      isRubricEligibleForCalculation(r.status || 'ACTIVE', endDate, r.valid_from, r.valid_to, periodStartDate)
    );

    const rubricas = activeDbRubrics.map((r: any) => {
      const inc = resolveRubricIncidence(r, rubricContext, dbIncidences || []);
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        type: r.type,
        category: r.category,
        rubric_kind: r.rubric_kind || undefined,
        status: r.status || 'ACTIVE',
        is_system: r.is_system || false,
        esocial_nature: r.esocial_nature || undefined,
        legal_basis: r.legal_basis || undefined,
        version: r.version || 1,
        // Normaliza valores de calculation_form para o formato do motor
        calculation_form: normalizeCalcForm(r.calculation_form || r.calculation_type || 'FIXED'),
        calculation_base: r.calculation_base,
        percentage: r.percentage,
        quantity: r.quantity,
        divisor: r.divisor,
        factor: r.factor,
        formula: r.formula,
        calculation_order: r.calculation_order ?? 100,
        incidencias: {
          inss: inc.inss,
          irrf: inc.irrf,
          fgts: inc.fgts,
          inss_patronal: inc.inss_patronal,
          rat: inc.rat,
          terceiros: inc.terceiros,
          gera_base_inss: inc.inss,
          gera_base_irrf: inc.irrf,
          gera_base_fgts: inc.fgts,
        }
      } as Rubric;
    });

    // 3.5 Busca Adiantamentos (se for folha MENSAL) para realizar o Desconto
    let advancePayslips: any[] = [];
    if (period.type === 'MONTHLY') {
      const { data: advPeriods, error: advPeriodErr } = await supabase
        .from('payroll_periods')
        .select('id')
        .eq('tenant_id', tenant_id)
        .eq('type', 'ADVANCE')
        .eq('month', period.month)
        .eq('year', period.year)
        .in('status', ['CLOSED', 'CONFERENCE', 'CALCULATED']);

      if (advPeriodErr) {
        debugLogs.push({ step: 'advData fetch error', advPeriodErr, periodMonth: period.month, periodYear: period.year });
      } else if (advPeriods && advPeriods.length > 0) {
        const advPeriodIds = advPeriods.map(p => p.id);
        
        const { data: advData, error: advErr } = await supabase
          .from('payslips')
          .select(`
            contract_id,
            total_earnings,
            payslip_items (
              amount,
              type,
              payroll_rubrics!payslip_items_rubric_id_fkey (
                code
              )
            )
          `)
          .eq('tenant_id', tenant_id)
          .in('period_id', advPeriodIds);
          
        debugLogs.push({ step: 'advData fetch success', advData, advErr, periodMonth: period.month, periodYear: period.year, advPeriodIds });

        if (advData) {
          advancePayslips = advData;
        }
      } else {
        debugLogs.push({ step: 'advData fetch - no periods', periodMonth: period.month, periodYear: period.year });
      }
    }

    // 3.6 Busca Empréstimos Consignados Ativos (Crédito do Trabalhador / FGTS Digital)
    let employeeLoans: any[] = [];
    let loansQuery = supabase
      .from('employee_loans')
      .select('*')
      .eq('tenant_id', tenant_id)
      .eq('status', 'ACTIVE');

    if (contractIds.length > 0) {
      loansQuery = loansQuery.in('contract_id', contractIds);
    }

    const { data: loansData, error: loansErr } = await loansQuery;
    if (loansErr) {
      debugLogs.push({ step: 'loans fetch error', loansErr });
    } else if (loansData) {
      employeeLoans = loansData;
    }

    // T15: Busca solicitações de férias que cruzam com a competência (start_date <= endOfMonth AND end_date >= startOfMonth)
    const startOfMonth = formatDate(period.year, period.month, 1);
    const endOfMonth = formatDate(period.year, period.month, getDaysInMonth(period.year, period.month));

    let vacQuery = supabase
      .from('vacation_requests')
      .select('*, vacation_vesting_periods!inner(contract_id)')
      .eq('tenant_id', tenant_id)
      .lte('start_date', endOfMonth)
      .gte('end_date', startOfMonth)
      .in('status', ['APPROVED_DP', 'PAID', 'TAKEN']);

    if (contractIds.length > 0) {
      vacQuery = vacQuery.in('vacation_vesting_periods.contract_id', contractIds);
    }

    const { data: vacationRequests } = await vacQuery;

    const vacations = (vacationRequests || []).map((v: any) => ({
      ...v,
      contract_id: v.vacation_vesting_periods.contract_id
    }));

    // 3.7 Busca Adiantamentos de 13º para Desconto (se for THIRTEENTH_2)
    let thirteenthAdvances: any[] = [];
    if (period.type === 'THIRTEENTH_2') {
      const { data: thirteenthData } = await supabase
        .from('payslip_items')
        .select('amount, payslips!inner(contract_id, payroll_periods!inner(year, status)), payroll_rubrics!inner(code)')
        .eq('payslips.tenant_id', tenant_id)
        .eq('payslips.payroll_periods.year', period.year)
        .in('payroll_rubrics.code', ['602', '405'])
        .in('payslips.payroll_periods.status', ['CLOSED', 'CONFERENCE', 'CALCULATED']); // Aceita calculados para flexibilidade de recálculo no mesmo mês
      
      if (thirteenthData) {
        thirteenthAdvances = thirteenthData;
      }
    }

    // 3.8 T16: Busca bases de INSS já tributadas em outras folhas da mesma competência para os contratos
    let existingCompetencePayslips: any[] = [];
    if (period.type !== 'THIRTEENTH_1' && period.type !== 'THIRTEENTH_2') {
      let queryOtherPayslips = supabase
        .from('payslips')
        .select('contract_id, base_inss, payroll_periods!inner(id, type, year, month, status)')
        .eq('tenant_id', tenant_id)
        .eq('payroll_periods.year', period.year)
        .eq('payroll_periods.month', period.month)
        .neq('period_id', period_id)
        .in('payroll_periods.type', ['MONTHLY', 'VACATION', 'COMPLEMENTARY'])
        .in('payroll_periods.status', ['CLOSED', 'CONFERENCE', 'CALCULATED']);

      if (contractIds.length > 0) {
        queryOtherPayslips = queryOtherPayslips.in('contract_id', contractIds);
      }

      const { data: otherData } = await queryOtherPayslips;
      existingCompetencePayslips = otherData || [];
    }

    // T9/T10: Mapeamento de contrato para empresa e cálculo de holerites em memória
    const contractCompanyMap: Record<string, string> = {};
    for (const c of contracts || []) {
      if (c.id && c.company_id) {
        contractCompanyMap[c.id] = c.company_id;
      }
    }

    const calculatedPayslips: RawCalculatedPayslip[] = [];
    const results = [];
    const errors: Array<{ contract_id: string; worker_id: string; error: string }> = [];

    // 4. Processa o Motor para cada Contrato
    for (const contract of contracts || []) {
      // T11: Ignorar contrato com admissão em mês futuro (Doc §4)
      if (shouldSkipFutureAdmission(contract.admission_date, period.year, period.month)) {
        continue;
      }
      
      const eventos: any[] = [];
      let applicableRubrics = rubricas;

      if (period.type === 'ADVANCE') {
        // Se o funcionário optou por não receber adiantamento, pula ele
        if (contract.receives_advance === false) continue;

        // Folha de Adiantamento: Busca estrita pela rubrica 250 no catálogo (T12)
        applicableRubrics = rubricas.filter(r => r.code === '250');
        let rubricAdvEarning = applicableRubrics[0];

        if (!rubricAdvEarning) {
          throw new Error("Rubrica de Adiantamento [250] ausente no catálogo da empresa. Cadastre a rubrica 250 antes de calcular.");
        }

        if (rubricAdvEarning) {
          eventos.push({
            rubric_id: rubricAdvEarning.id,
            manual_value: contract.base_salary * ((rubricAdvEarning.percentage || 40) / 100),
            quantity: 1
          });
        }

        // Provisão Proporcional de Empréstimos Consignados no Vale (reserva para proteger saldo final)
        const contractLoans = employeeLoans.filter((l: any) => l.contract_id === contract.id);
        for (const loan of contractLoans) {
          if (loan.provision_on_advance) {
            const provPct = loan.advance_provision_percentage !== null && loan.advance_provision_percentage !== undefined
              ? Number(loan.advance_provision_percentage)
              : 40;
            const provisionVal = round2(Number(loan.installment_amount) * (provPct / 100));
            if (provisionVal > 0) {
              let r807 = applicableRubrics.find((r: any) => r.code === '807');
              if (!r807) {
                r807 = rubricas.find((r: any) => r.code === '807');
                if (r807) applicableRubrics.push(r807);
              }
              if (r807) {
                eventos.push({
                  rubric_id: r807.id,
                  manual_value: provisionVal,
                  quantity: 1
                });
              }
            }
          }
        }
      } else if (period.type === 'VACATION') {
        const contractVacations = vacations.filter((v: any) => v.contract_id === contract.id);
        
        if (contractVacations.length > 0) {
          applicableRubrics = rubricas.filter((r: any) => ['501', '502', '503', '504', '602', '901', '902', '903'].includes(r.code));

          // Base de cálculo das férias: salário base + adicionais habituais (CLT art. 142 § 5º)
          let baseRemuneracao = contract.base_salary;
          const contractFixedEvents = fixedEventsByContract[contract.id] || [];
          for (const fe of contractFixedEvents) {
            const rub = rubricas.find((r: any) => r.id === fe.rubric_id);
            if (rub && rub.type === 'EARNING') {
              if (fe.value_type === 'PERCENT') {
                const baseVal = rub.calculation_base === 'SALARIO_MINIMO' 
                  ? (general_legal_parameters?.minimum_wage || 1621) 
                  : contract.base_salary;
                baseRemuneracao = round2(baseRemuneracao + (baseVal * ((fe.value || 0) / 100)));
              } else {
                baseRemuneracao = round2(baseRemuneracao + (fe.value || 0));
              }
            }
          }

          const totalDaysTaken = contractVacations.reduce((acc: number, v: any) => acc + (v.days_taken || 0), 0);
          const totalCashAllowanceDays = contractVacations.reduce((acc: number, v: any) => acc + (v.cash_allowance_days || 0), 0);
          const hasAdvance13th = contractVacations.some((v: any) => Boolean(v.advance_13th_salary));

          const r501 = applicableRubrics.find((r: any) => r.code === '501');
          if (r501 && totalDaysTaken > 0) {
            const val501 = round2((baseRemuneracao / 30) * totalDaysTaken);
            eventos.push({ rubric_id: r501.id, manual_value: val501, quantity: totalDaysTaken });
            
            const r502 = applicableRubrics.find((r: any) => r.code === '502');
            if (r502) {
              const val502 = round2(val501 / 3);
              eventos.push({ rubric_id: r502.id, manual_value: val502, quantity: 1 });
            }
          }

          if (totalCashAllowanceDays > 0) {
            const r503 = applicableRubrics.find((r: any) => r.code === '503');
            if (r503) {
              const val503 = round2((baseRemuneracao / 30) * totalCashAllowanceDays);
              eventos.push({ rubric_id: r503.id, manual_value: val503, quantity: totalCashAllowanceDays });

              const r504 = applicableRubrics.find((r: any) => r.code === '504');
              if (r504) {
                const val504 = round2(val503 / 3);
                eventos.push({ rubric_id: r504.id, manual_value: val504, quantity: 1 });
              }
            }
          }

          if (hasAdvance13th) {
            const r602 = applicableRubrics.find((r: any) => r.code === '602');
            if (r602) {
              eventos.push({ rubric_id: r602.id, manual_value: round2(contract.base_salary / 2), quantity: 1 });
            }
          }
        }
      } else if (period.type === 'THIRTEENTH_1' || period.type === 'THIRTEENTH_2') {
         // Lógica do 13º Salário (T19: Avos com precisão legal, faltas e médias de variáveis)
         const avosResult = calculateThirteenthAvos(
           contract.admission_date,
           period.year,
           period.month || 12
         );
         const avos = avosResult.totalAvos;

         // Média de variáveis habituais (Súmulas 45 e 60 TST) caso informada em evento
         const variableAverages = 0;

         if (period.type === 'THIRTEENTH_1') {
            applicableRubrics = rubricas.filter(r => r.code === '602');
            const r602 = applicableRubrics[0];
            if (r602 && avos > 0) {
               const vals = calculateThirteenthValues(contract.base_salary, variableAverages, avos, 'THIRTEENTH_1');
               eventos.push({ rubric_id: r602.id, manual_value: vals.firstInstallmentGross, quantity: avos });
            }
         } else if (period.type === 'THIRTEENTH_2') {
            applicableRubrics = rubricas.filter(r => ['601', '608', '901', '902', '903'].includes(r.code));
            
            // Verifica descontos de adiantamento de 13º (rubricas 405 e 602 pagas no ano)
            const contractAdvances = thirteenthAdvances.filter(a => a.payslips.contract_id === contract.id);
            let totalAdvance = 0;
            for (const adv of contractAdvances) {
               totalAdvance += Number(adv.amount);
            }

            const vals = calculateThirteenthValues(contract.base_salary, variableAverages, avos, 'THIRTEENTH_2', totalAdvance);

            const r601 = applicableRubrics.find(r => r.code === '601');
            if (r601 && avos > 0) {
               eventos.push({ rubric_id: r601.id, manual_value: vals.secondInstallmentGross, quantity: avos });
            }
            
            if (vals.advanceDeduction > 0) {
               const r608 = applicableRubrics.find(r => r.code === '608');
               if (r608) {
                  eventos.push({ rubric_id: r608.id, manual_value: vals.advanceDeduction, quantity: 1 });
               }
            }
         }

      } else {
        // Folha Mensal/Outras: Exclui rubricas de férias e 13º para não duplicarem na folha normal (se aplicável)
        applicableRubrics = rubricas.filter(r => {
           if (!r.code && !r.name) return true;
           const c = r.code || '';
           const n = (r.name || '').toLowerCase();
           // Removemos a exclusão de 301 (Adic Noturno) e série 400 (Comissões/Prêmios) pois eles entram na folha mensal
           if (['405', '601', '602', '608'].includes(c)) return false;
           if (n.includes('adiantamento quinzenal') || n.includes('férias') || n.includes('13º') || n.includes('décimo terceiro')) return false;
           return true;
        });

        // BUG 1 fix: Busca salário base por código '101' OU '1001' (compatibilidade com rubricas manuais)
        const salarioRubric = applicableRubrics.find(r => r.code === '101' || r.code === '1001' || (r.name && (r.name.toLowerCase().includes('salário base') || r.name.toLowerCase().includes('salario base'))));
        if (salarioRubric) {
          eventos.push({ rubric_id: salarioRubric.id, quantity: 30, manual_value: 0 });
        }


        // Injeta Benefícios como eventos manuais
        const contractBenefits = employeeBenefits?.filter(b => b.contract_id === contract.id) || [];
        for (const eb of contractBenefits) {
          const catalog = Array.isArray(eb.benefits_catalog) ? eb.benefits_catalog[0] : eb.benefits_catalog;
          if (!catalog || !catalog.rubric_id || catalog.discount_type === 'NONE') continue;

          const discountVal = eb.custom_discount_value !== null ? eb.custom_discount_value : catalog.default_discount_value;
          
          let calculatedValue = 0;
          if (catalog.discount_type === 'PERCENTAGE') {
            calculatedValue = contract.base_salary * (discountVal / 100);
          } else if (catalog.discount_type === 'FIXED_VALUE') {
            calculatedValue = discountVal;
          }

          if (calculatedValue > 0) {
            eventos.push({
              rubric_id: catalog.rubric_id,
              manual_value: calculatedValue,
              quantity: 1
            });
          }
        }

        // Injeta Adicionais e Proventos Fixos (Insalubridade, Periculosidade, etc)
      const contractFixedEvents = employeeFixedEvents?.filter(fe => {
         if (fe.contract_id !== contract.id) return false;
         if (!fe.is_active) return false;
         
         const periodStart = new Date(period.year, period.month - 1, 1);
         const periodEnd = new Date(period.year, period.month, 0);
         
         const feStart = new Date(fe.start_date);
         if (feStart > periodEnd) return false;
         
         if (fe.end_date) {
           const feEnd = new Date(fe.end_date);
           if (feEnd < periodStart) return false;
         }
         return true;
      }) || [];

      for (const fe of contractFixedEvents) {
        eventos.push({
          rubric_id: fe.rubric_id,
          manual_value: fe.value,
          percentage: fe.value_type === 'PERCENT' ? fe.value : undefined,
          value_type: fe.value_type || 'AMOUNT',
          quantity: fe.quantity || 1
        });
      }

      // Injeta Desconto de Adiantamento se houver na competência
      if (period.type === 'MONTHLY') {
        const contractAdvance = advancePayslips.find(a => a.contract_id === contract.id);
        debugLogs.push({ step: 'MONTHLY deduction check', contractId: contract.id, contractAdvance });
        if (contractAdvance && contractAdvance.total_earnings > 0) {
          let rubricAdvDeduction = applicableRubrics.find(r => r.code === '850');
          if (!rubricAdvDeduction) {
             // Procura na lista global do catálogo
             rubricAdvDeduction = rubricas.find(r => r.code === '850');
             if (rubricAdvDeduction) applicableRubrics.push(rubricAdvDeduction);
          }
          if (!rubricAdvDeduction) {
             throw new Error("Rubrica de Desconto de Adiantamento [850] ausente no catálogo da empresa. Cadastre a rubrica 850 antes de calcular.");
          }
          eventos.push({
            rubric_id: rubricAdvDeduction.id,
            manual_value: contractAdvance.total_earnings,
            quantity: 1
          });

          // Estorno / Devolução da Provisão retida no Adiantamento (rubrica 407 - Provento)
          let totalProvisionRetained = 0;
          if (Array.isArray(contractAdvance.payslip_items)) {
            for (const item of contractAdvance.payslip_items) {
              const rCode = item.payroll_rubrics?.code;
              if (rCode === '807' || rCode === '805') {
                totalProvisionRetained = round2(totalProvisionRetained + Number(item.amount || 0));
              }
            }
          }

          if (totalProvisionRetained > 0) {
            let r407 = applicableRubrics.find((r: any) => r.code === '407');
            if (!r407) {
              r407 = rubricas.find((r: any) => r.code === '407');
              if (r407) applicableRubrics.push(r407);
            }
            if (r407) {
              eventos.push({
                rubric_id: r407.id,
                manual_value: totalProvisionRetained,
                quantity: 1
              });
            }
          }
        }

        // Injeta Desconto Oficial Integral do Empréstimo Consignado (rubrica 805 - Desconto)
        const contractLoans = employeeLoans.filter((l: any) => l.contract_id === contract.id);
        for (const loan of contractLoans) {
          const installmentVal = round2(Number(loan.installment_amount));
          if (installmentVal > 0) {
            let r805 = applicableRubrics.find((r: any) => r.code === '805');
            if (!r805) {
              r805 = rubricas.find((r: any) => r.code === '805');
              if (r805) applicableRubrics.push(r805);
            }
            if (r805) {
              eventos.push({
                rubric_id: r805.id,
                manual_value: installmentVal,
                quantity: 1
              });
            }
          }
        }
      }
    } // End of else (period.type !== 'ADVANCE')

    // ==========================================
    // EVENTOS VARIÁVEIS DA COMPETÊNCIA (Lançamentos manuais específicos cadastrados para o período)
    // ==========================================
    const contractVars = variableEvents?.filter((v: any) => v.contract_id === contract.id) || [];
    for (const v of contractVars) {
      eventos.push({
        rubric_id: v.rubric_id,
        manual_value: v.amount,
        quantity: v.quantity || 1
      });

      if (!applicableRubrics.find((r: any) => r.id === v.rubric_id)) {
        let rub = rubricas.find((r: any) => r.id === v.rubric_id);
        if (!rub) {
          const raw = dbRubrics?.find((r: any) => r.id === v.rubric_id);
          if (raw) {
            const inc = resolveRubricIncidence(raw, rubricContext, dbIncidences || []);
            rub = {
              id: raw.id,
              code: raw.code,
              name: raw.name,
              type: raw.type,
              category: raw.category,
              rubric_kind: raw.rubric_kind || undefined,
              status: raw.status || 'ACTIVE',
              is_system: raw.is_system || false,
              esocial_nature: raw.esocial_nature || undefined,
              legal_basis: raw.legal_basis || undefined,
              version: raw.version || 1,
              calculation_form: normalizeCalcForm(raw.calculation_form || raw.calculation_type || 'FIXED'),
              calculation_base: raw.calculation_base,
              percentage: raw.percentage,
              quantity: raw.quantity,
              divisor: raw.divisor,
              factor: raw.factor,
              formula: raw.formula,
              calculation_order: raw.calculation_order ?? 100,
              incidencias: {
                inss: inc.inss,
                irrf: inc.irrf,
                fgts: inc.fgts,
                inss_patronal: inc.inss_patronal,
                rat: inc.rat,
                terceiros: inc.terceiros,
                gera_base_inss: inc.inss,
                gera_base_irrf: inc.irrf,
                gera_base_fgts: inc.fgts,
              }
            } as Rubric;
          }
        }
        if (rub) applicableRubrics.push(rub);
      }
    }

    // ==========================================
    // DEDUÇÕES FIXAS (T17: Filtradas por elegibilidade do período e apply_on_types)
    // ==========================================
    const contractDeductions = employeeDeductions?.filter(d => {
       if (d.contract_id !== contract.id) return false;
       return isDeductionEligibleForPeriod(d, period.type, period.year, period.month);
    }) || [];
    
    for (const d of contractDeductions) {
      if (d.rubric_id && d.value > 0) {
        let valorFinal = Number(d.value);
        if (d.amount_type === 'PERCENTAGE') {
          valorFinal = calculateDeductionAmount(d, contract.base_salary);
        } else if (d.total_limit && d.total_limit > 0 && valorFinal > d.total_limit) {
          valorFinal = Number(d.total_limit);
        }

        if (valorFinal > 0) {
          eventos.push({
            rubric_id: d.rubric_id,
            manual_value: valorFinal,
            value_type: d.amount_type === 'PERCENTAGE' ? 'PERCENT' : 'AMOUNT',
            percentage: d.amount_type === 'PERCENTAGE' ? d.value : undefined,
            quantity: 1
          });
        }
        
        // BUG FIX: Garante que a rubrica de dedução conste em applicableRubrics (vital p/ folha de Adiantamento, Férias ou 13º)
        if (!applicableRubrics.find(r => r.id === d.rubric_id)) {
            const rub = rubricas.find(r => r.id === d.rubric_id);
            if (rub) applicableRubrics.push(rub);
        }
      }
    }

      // T11: Calcula dias trabalhados proporcionais (Doc §4)
      let diasTrabalhados = calculateWorkingDays(contract.admission_date, period.year, period.month);

      // T15: Subtrai dias comerciais de férias no mês (se for MENSAL), somando todas as solicitações que cruzam o mês
      if (period.type === 'MONTHLY') {
        const contractVacations = vacations.filter((v: any) => v.contract_id === contract.id);
        if (contractVacations.length > 0) {
          const vacResult = calculateVacationDaysInMonth(
            contractVacations,
            period.year,
            period.month,
            diasTrabalhados
          );
          diasTrabalhados = vacResult.remainingWorkedDays;
        }
      }

      // Calcula dias úteis e inúteis do mês
      let dias_uteis = 0;
      let dias_inuteis = 0;
      const daysInMonth = new Date(period.year, period.month, 0).getDate();
      for (let day = 1; day <= daysInMonth; day++) {
        const d = new Date(period.year, period.month - 1, day);
        const dateStr = `${period.year}-${String(period.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        
        if (d.getDay() === 0 || holidaysSet.has(dateStr)) { // Domingo ou Feriado
          dias_inuteis++;
        } else {
          dias_uteis++;
        }
      }
      // T4: DSR usa dias reais do calendário da competência (removida normalização artificial para 30 dias)

      // Calcula o Divisor baseado na jornada de trabalho
      let divisor = 220; // Default CLT 44h
      const schedule = Array.isArray(contract.work_schedules) ? contract.work_schedules[0] : contract.work_schedules;
      if (schedule) {
          if (schedule.divisor) {
              divisor = schedule.divisor;
          } else if (schedule.weekly_hours) {
              divisor = (schedule.weekly_hours / 6) * 30;
          }
      }

      // T19: Avaliação de dependentes para IRRF com base em idade, parentesco e duplicidade (Art. 35 Lei 9.250/95)
      let numDependentesIRRF = 0;
      const workerPersonId = contract.workers?.person_id;
      if (workerPersonId && allDependents && allDependents.length > 0) {
        const workerDeps = allDependents.filter((d: any) => d.person_id === workerPersonId);
        const depEval = evaluateIRRFDependents(workerDeps, period.year, period.month);
        numDependentesIRRF = depEval.eligibleCount;
      }

      // T19: Identificação de Menor Aprendiz (alíquota reduzida de FGTS de 2%)
      const isApprentice = Boolean(
        contract.is_apprentice ||
        contract.contract_type?.toUpperCase() === 'APPRENTICE' ||
        contract.contract_type?.toUpperCase() === 'MENOR_APRENDIZ' ||
        contract.contract_types?.name?.toLowerCase().includes('aprendiz')
      );

      // T16: Consolida a base de INSS já tributada de outras folhas do mesmo contrato e competência
      const previousBaseInss = existingCompetencePayslips
        .filter((p: any) => p.contract_id === contract.id)
        .reduce((sum: number, p: any) => sumMoney(sum, p.base_inss || 0), 0);

      const contextData = {
        competencia: `${period.month}/${period.year}`,
        tipo_folha: period.type,
        empregado_id: contract.worker_id,
        contrato_id: contract.id,
        salario_base: contract.base_salary,
        salario_minimo: Number(general_legal_parameters.minimum_wage),
        dias_trabalhados: diasTrabalhados,
        dias_uteis: dias_uteis,
        dias_inuteis: dias_inuteis,
        divisor: divisor,
        num_dependentes: numDependentesIRRF,
        is_apprentice: isApprentice,
        rubricas: applicableRubrics.map((r: any) => structuredClone(r)),
        eventos: eventos,
        allow_cumulative_hazard_allowances: Boolean(contract.allow_cumulative_hazard_allowances),
        base_inss_already_taxed: previousBaseInss,
        contract_incidences: contract.contract_types,
        inss_parameters: inss_parameters,
        irrf_parameters: irrf_parameters,
        general_legal_parameters: general_legal_parameters
      };

      const context = new PayrollContext(contextData);
      const engine = new PayrollEngine(context);
      const result = await engine.run();

      // T5: Erro explícito de cálculo - não grava holerite zerado e registra na lista de erros
      if (result.status && result.status.startsWith('ERRO_CALCULO')) {
        errors.push({
          contract_id: contract.id,
          worker_id: contract.worker_id,
          error: result.status,
        });
        continue;
      }

      // 4.5 Ajuste para Folha Complementar
      if (period.type === 'COMPLEMENTARY' && period.parent_period_id) {
        const { data: originalPayslip } = await supabase
          .from('payslips')
          .select('id, total_earnings, total_deductions, payslip_items(rubric_id, amount)')
          .eq('period_id', period.parent_period_id)
          .eq('contract_id', contract.id)
          .single();

        if (originalPayslip && originalPayslip.payslip_items) {
          for (const mem of result.memoria_calculo) {
             const originalItem = originalPayslip.payslip_items.find((i: any) => i.rubric_id === mem.rubric_id);
             if (originalItem) {
                mem.result_value = Math.max(0, mem.result_value - originalItem.amount);
             }
          }
          
          result.total_proventos = 0;
          result.total_descontos = 0;
          for (const mem of result.memoria_calculo) {
             if (mem.result_value > 0 && mem.rubric_id.includes('-')) {
                const rub = rubricas.find(r => r.id === mem.rubric_id);
                if (rub?.type === 'EARNING') result.total_proventos += mem.result_value;
                if (rub?.type === 'DEDUCTION') result.total_descontos += mem.result_value;
             }
          }
          result.liquido = result.total_proventos - result.total_descontos;
          
          // Note: for MVP we do not recalculate bases explicitly after subtraction, 
          // they usually remain as total simulated bases minus what was paid.
          // Adjusting bases for purely complementary reports can be done later if needed.
        }
      }

      // 5. Prepara os itens e valida a invariante contábil (T6: itens = totais)
      const validRubricIds = new Set(rubricas.map(r => r.id));
      const rawItemsToInsert: Array<{
        tenant_id: string;
        rubric_id: string;
        reference: string;
        amount: number;
        type: 'EARNING' | 'DEDUCTION' | 'BASE';
      }> = [];

      for (const mem of result.memoria_calculo) {
        if (mem.result_value > 0) {
           // Insere apenas rubricas cadastradas no BD (UUID válido)
           if (validRubricIds.has(mem.rubric_id)) {
              const rub = rubricas.find(r => r.id === mem.rubric_id);
              rawItemsToInsert.push({
                tenant_id,
                rubric_id: mem.rubric_id,
                reference: mem.quantity_used ? mem.quantity_used.toString() : '',
                amount: mem.result_value,
                type: (rub?.type as any) || 'EARNING'
              });
           }
        }
      }

      // Validação da invariante contábil antes de gravar o holerite:
      // Soma de EARNING deve fechar com total_proventos e DEDUCTION com total_descontos.
      // Rubricas do tipo BASE (ex: FGTS 903) não entram nas somas de proventos nem de descontos.
      const sumEarnings = sumMoney(
        rawItemsToInsert
          .filter(i => i.type === 'EARNING')
          .map(i => i.amount)
      );
      const sumDeductions = sumMoney(
        rawItemsToInsert
          .filter(i => i.type === 'DEDUCTION')
          .map(i => i.amount)
      );

      const diffEarnings = Math.abs(subtractMoney(sumEarnings, result.total_proventos));
      const diffDeductions = Math.abs(subtractMoney(sumDeductions, result.total_descontos));

      if (diffEarnings > 0.01 || diffDeductions > 0.01) {
        errors.push({
          contract_id: contract.id,
          worker_id: contract.worker_id,
          error: `Invariante violada: itens do holerite não fecham com os totais no contrato ${contract.id}. Proventos: itens=${sumEarnings.toFixed(2)}, total=${result.total_proventos.toFixed(2)} (dif: ${diffEarnings.toFixed(2)}). Descontos: itens=${sumDeductions.toFixed(2)}, total=${result.total_descontos.toFixed(2)} (dif: ${diffDeductions.toFixed(2)}).`,
        });
        continue;
      }

      // 6. Acumula o holerite calculado em memória (T9 - Persistência Atômica)
      calculatedPayslips.push({
        contract_id: contract.id,
        total_earnings: result.total_proventos,
        total_deductions: result.total_descontos,
        net_salary: result.liquido,
        base_inss: result.bases.inss,
        base_irrf: result.bases.irrf,
        base_fgts: result.bases.fgts,
        fgts_month: result.total_fgts,
        status: 'CALCULATED',
        legal_version_id: activeVersion.id,
        engine_version: ENGINE_VERSION,
        rubrics_version: '1.0.0',
        rules_version: '1.0.0',
        inss_table_version: activeVersion.version_name || activeVersion.id,
        irrf_table_version: activeVersion.version_name || activeVersion.id,
        fgts_table_version: activeVersion.version_name || activeVersion.id,
        items: rawItemsToInsert.map(i => ({
          rubric_id: i.rubric_id,
          reference: i.reference,
          amount: i.amount,
          type: i.type,
        })),
        memory: result.memoria_calculo.map(m => ({
          step_name: m.step_name,
          base_value: m.base_value,
          quantity_used: m.quantity_used,
          percentage_used: m.percentage_used,
          parsed_formula: m.parsed_formula,
          result_value: m.result_value,
          origin: m.origin,
          engine_version: ENGINE_VERSION,
        })),
      });

      results.push({ contract_id: contract.id, net: result.liquido, status: result.status });
    }

    // T5/T9: Se houver erros de cálculo em qualquer contrato, aborta e restaura status do período
    if (errors.length > 0) {
      await supabase
        .from('payroll_periods')
        .update({ status: 'DRAFT' })
        .eq('id', period_id)
        .eq('status', 'CALCULATING');

      return new Response(
        JSON.stringify({
          success: false,
          error: "Erros encontrados no cálculo da folha. Nenhum holerite inconsistente foi gravado.",
          errors,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 422 }
      );
    }

    // 6.5 Calcula Impostos Patronais por Empresa a partir de TODOS os holerites do período (T10)
    let existingPayslipsForTaxes: ExistingPayslipBase[] = [];

    // Se for recálculo de contrato específico, busca os demais holerites já existentes no banco do período
    if (contract_id_filter) {
      const { data: otherPayslips } = await supabase
        .from('payslips')
        .select('contract_id, base_inss, base_fgts, employment_contracts!inner(company_id)')
        .eq('period_id', period_id)
        .neq('contract_id', contract_id_filter);

      if (otherPayslips) {
        existingPayslipsForTaxes = otherPayslips.map((p: any) => ({
          contract_id: p.contract_id,
          company_id: p.employment_contracts?.company_id,
          base_inss: Number(p.base_inss) || 0,
          base_fgts: Number(p.base_fgts) || 0,
        }));
      }
    }

    const consolidatedCompanyTotals = aggregateCompanyBases({
      calculatedPayslips: calculatedPayslips.map((p) => ({
        contract_id: p.contract_id,
        base_inss: p.base_inss,
        base_fgts: p.base_fgts,
      })),
      existingPayslips: existingPayslipsForTaxes,
      contractCompanyMap,
    });

    const companyTaxesToInsert = calculateConsolidatedEmployerTaxes({
      tenant_id,
      period_id,
      companyTotals: consolidatedCompanyTotals,
      companies: companies || [],
    });

    // 7. Persistência Atômica Transacional via RPC save_payroll_period (T9)
    const atomicPayload = buildAtomicPayrollPayload({
      tenant_id,
      period_id,
      contract_id_filter: contract_id_filter || null,
      payslips: calculatedPayslips,
      company_taxes: companyTaxesToInsert,
    });

    const { data: saveResult, error: saveError } = await supabase.rpc('save_payroll_period', {
      p_period_id: period_id,
      p_payload: atomicPayload,
    });

    if (saveError) {
      await supabase
        .from('payroll_periods')
        .update({ status: 'DRAFT' })
        .eq('id', period_id)
        .eq('status', 'CALCULATING');

      throw new Error(`Falha na persistência atômica da folha: ${saveError.message}`);
    }

    return new Response(
      JSON.stringify({ success: true, processed: results.length, results }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200 }
    );
  } catch (error: any) {
    try {
      if (supabase && period_id) {
        await supabase
          .from('payroll_periods')
          .update({ status: 'DRAFT' })
          .eq('id', period_id)
          .eq('status', 'CALCULATING');
      }
    } catch (_) {
      // Ignora erro no reset do status
    }
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});
