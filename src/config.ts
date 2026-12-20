// Reglas que muestra la app. Las que realmente se aplican están en la base de datos
// (supabase/migrations/012_guardias_v2.sql). Si cambiás una, cambiá las dos.
/** Bomberos que se pueden anotar en cada guardia. Con el chofer son 11 lugares. */
export const MAX_POR_GUARDIA = 10
export const LUGARES_CON_CHOFER = MAX_POR_GUARDIA + 1
/** Con menos componentes (chofer incluido) la guardia se resalta para que se anoten */
export const MINIMO_COMPONENTES = 4
export const MINUTOS_RETENCION = 10

export const NOMBRE_CUARTEL = 'Cuartel Central'

// Opcional: horario de cada franja, se muestra debajo del nombre. Ej: '8 a 20 h'
export const HORARIO: Record<'dia' | 'noche', string> = {
  dia: '',
  noche: '',
}
