// Validação de identificadores e campos do cadastro de pacientes.
//
// Espelha as regras do backend (backend/src/routes/clinicalPlatform.js:
// validCpf com dígitos verificadores; CNS com 15 dígitos) para que o
// formulário rejeite cedo o que o servidor rejeitaria de qualquer forma.
// Funções puras, sem dependência de React, para poderem ser cobertas por
// testes quando o frontend-v2 ganhar um runner (hoje não há setup de
// testes: sem script "test" e sem vitest/jest no package.json).

export function onlyDigits(value: string): string {
  return String(value || '').replace(/\D/g, '');
}

export function isValidCpf(value: string): boolean {
  const cpf = onlyDigits(value);
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digit = (base: string): number => {
    let sum = 0;
    for (let i = 0; i < base.length; i++) sum += Number(base[i]) * (base.length + 1 - i);
    const mod = (sum * 10) % 11;
    return mod === 10 ? 0 : mod;
  };
  return digit(cpf.slice(0, 9)) === Number(cpf[9]) && digit(cpf.slice(0, 10)) === Number(cpf[10]);
}

// O backend aceita qualquer CNS com 15 dígitos (CNS_RE = /^\d{15}$/);
// a validação aqui não inventa regra mais rígida que a do servidor.
export function isValidCns(value: string): boolean {
  return /^\d{15}$/.test(onlyDigits(value));
}

export function formatCpf(value: string): string {
  const digits = onlyDigits(value).slice(0, 11);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

export type PatientFormInput = {
  nome: string;
  cpf: string;
  cns?: string;
  birthDate?: string;
  motherName?: string;
};

export type FormError = { field: string; message: string };

export function validatePatientInput(input: PatientFormInput): FormError[] {
  const errors: FormError[] = [];
  const nome = String(input.nome || '').trim();
  if (nome.length < 2) errors.push({ field: 'nome', message: 'Informe o nome completo do paciente.' });
  else if (nome.length > 120) errors.push({ field: 'nome', message: 'O nome deve ter no máximo 120 caracteres.' });
  if (!isValidCpf(input.cpf)) errors.push({ field: 'cpf', message: 'Informe um CPF válido com 11 dígitos.' });
  const cns = onlyDigits(input.cns || '');
  if (cns && !isValidCns(cns)) errors.push({ field: 'cns', message: 'O CNS deve conter 15 dígitos.' });
  const birthDate = String(input.birthDate || '').trim();
  if (birthDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
      errors.push({ field: 'birthDate', message: 'Data de nascimento inválida.' });
    } else {
      const date = new Date(`${birthDate}T00:00:00`);
      if (Number.isNaN(date.getTime())) errors.push({ field: 'birthDate', message: 'Data de nascimento inválida.' });
      else if (date.getTime() > Date.now()) errors.push({ field: 'birthDate', message: 'A data de nascimento não pode estar no futuro.' });
    }
  }
  const motherName = String(input.motherName || '').trim();
  if (motherName.length > 120) errors.push({ field: 'motherName', message: 'O nome da mãe deve ter no máximo 120 caracteres.' });
  return errors;
}
