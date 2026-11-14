/**
 * Word lists for in-video search (Spanish + English, accent-free, lowercase).
 *
 * CONCEPTS lets "meaning" search work without an embedding model: a query word that belongs to a
 * group also finds the group's other words ("dinero" finds "euros", "cobrar", "precio"...). With
 * the embedding model installed these still add a small keyword share to the semantic ranking.
 * Entries may be several words ("desde cero"); they are stemmed like the transcript.
 */
export const CONCEPTS: Record<string, string[]> = {
  money: [
    'dinero', 'pasta', 'plata', 'euros', 'euro', 'dolares', 'dolar', 'precio', 'cuesta', 'cuestan', 'costar', 'coste', 'costo',
    'pagar', 'pago', 'pagas', 'cobrar', 'cobro', 'cobra', 'ganar', 'gane', 'ganancia', 'ingresos', 'facturar', 'facturacion',
    'sueldo', 'salario', 'nomina', 'rico', 'ricos', 'riqueza', 'millonario', 'millones', 'millon', 'caro', 'barato', 'ahorro',
    'ahorrar', 'gasto', 'gastar', 'deuda', 'beneficio', 'margen', 'rentabilidad', 'capital', 'patrimonio',
    'money', 'cash', 'price', 'cost', 'pay', 'paid', 'earn', 'income', 'salary', 'rich', 'wealth', 'million', 'expensive', 'cheap', 'savings', 'profit', 'revenue',
  ],
  start: [
    'empezar', 'empece', 'empiezo', 'empieza', 'empiezas', 'comenzar', 'comence', 'comienzo', 'inicio', 'iniciar', 'arrancar', 'arranque',
    'principio', 'principiante', 'novato', 'desde cero', 'de cero', 'primer paso', 'primeros pasos', 'primera vez', 'lanzar', 'montar', 'emprender',
    'start', 'begin', 'beginner', 'first step', 'from scratch', 'getting started',
  ],
  advice: [
    'consejo', 'aconsejar', 'aconsejo', 'recomendar', 'recomiendo', 'recomendacion', 'sugerir', 'sugiero', 'deberias', 'tienes que',
    'lo que haria', 'yo haria', 'truco', 'clave', 'regla', 'secreto', 'evitar', 'evita', 'mi consejo',
    'advice', 'tip', 'tips', 'recommend', 'should', 'rule', 'key', 'secret', 'avoid',
  ],
  failure: [
    'error', 'errores', 'equivocarse', 'equivoque', 'fallo', 'fallar', 'fracaso', 'fracasar', 'perder', 'perdi', 'perdida', 'ruina', 'quiebra',
    'arruinar', 'problema', 'estafa', 'timo', 'mistake', 'fail', 'failure', 'lose', 'lost', 'scam', 'problem', 'broke',
  ],
  risk: [
    'riesgo', 'arriesgar', 'arriesgado', 'peligro', 'peligroso', 'cuidado', 'seguro', 'seguridad', 'garantia', 'proteger', 'volatilidad', 'miedo',
    'risk', 'risky', 'danger', 'safe', 'safety', 'guarantee', 'careful',
  ],
  success: [
    'exito', 'exitoso', 'triunfar', 'lograr', 'logro', 'conseguir', 'consegui', 'crecer', 'crecimiento', 'escalar', 'record', 'ganador',
    'success', 'successful', 'win', 'achieve', 'grow', 'growth',
  ],
  business: [
    'negocio', 'empresa', 'empresario', 'emprendedor', 'emprender', 'emprendimiento', 'startup', 'socio', 'cliente', 'venta', 'vender',
    'marketing', 'franquicia', 'tienda', 'facturar', 'competencia', 'business', 'company', 'entrepreneur', 'client', 'customer', 'sales', 'sell',
  ],
  real_estate: [
    'vivienda', 'casa', 'piso', 'inmueble', 'inmobiliario', 'inmobiliaria', 'alquiler', 'alquilar', 'inquilino', 'hipoteca', 'propiedad',
    'ladrillo', 'edificio', 'hotel', 'terreno', 'promotor', 'construccion', 'real estate', 'house', 'home', 'property', 'rent', 'mortgage', 'building',
  ],
  investing: [
    'invertir', 'inversion', 'inversor', 'rentabilidad', 'rentable', 'retorno', 'dividendo', 'bolsa', 'acciones', 'fondo', 'cartera',
    'diversificar', 'interes compuesto', 'plusvalia', 'revalorizacion', 'cripto', 'bitcoin', 'token', 'tokenizacion',
    'invest', 'investment', 'investor', 'return', 'stocks', 'portfolio', 'crypto',
  ],
  work: [
    'trabajo', 'trabajar', 'empleo', 'empleado', 'jefe', 'oficina', 'contrato', 'despido', 'profesion', 'horas', 'job', 'work', 'employee', 'boss', 'career',
  ],
  learning: [
    'aprender', 'aprendi', 'estudiar', 'estudios', 'universidad', 'carrera', 'colegio', 'formacion', 'curso', 'libro', 'leer',
    'educacion financiera', 'ensenar', 'learn', 'study', 'school', 'university', 'book', 'education',
  ],
  family: [
    'familia', 'padre', 'madre', 'padres', 'hijo', 'hija', 'mujer', 'marido', 'pareja', 'hermano', 'abuelo', 'amigo',
    'family', 'father', 'mother', 'son', 'daughter', 'wife', 'husband', 'kids', 'friend',
  ],
  health: [
    'salud', 'cuerpo', 'deporte', 'entrenar', 'entrenamiento', 'gimnasio', 'gym', 'dieta', 'comer', 'comida', 'peso', 'grasa', 'musculo',
    'dormir', 'estres', 'ansiedad', 'medico', 'cirugia', 'cirujano', 'operacion', 'paciente',
    'health', 'body', 'training', 'diet', 'weight', 'fat', 'muscle', 'sleep', 'stress', 'doctor', 'surgery', 'patient',
  ],
  future: [
    'futuro', 'proximos anos', 'tendencia', 'va a pasar', 'prediccion', 'dentro de', 'future', 'next years', 'trend', 'prediction',
  ],
  legal: [
    'impuestos', 'hacienda', 'fiscal', 'tributar', 'legal', 'ley', 'regulacion', 'normativa', 'abogado', 'cnmv', 'licencia',
    'tax', 'taxes', 'law', 'regulation', 'lawyer',
  ],
  mindset: [
    'mentalidad', 'disciplina', 'constancia', 'esfuerzo', 'sacrificio', 'motivacion', 'sueno', 'objetivo', 'meta', 'paciencia',
    'mindset', 'discipline', 'effort', 'goal', 'dream',
  ],
  story: [
    'historia', 'anecdota', 'me paso', 'una vez', 'recuerdo', 'me acuerdo', 'cuando era', 'de pequeno', 'story', 'remember',
  ],
};

/** Words dropped from "meaning" queries: function words and "talks about" phrasing. */
export const QUERY_STOPWORDS = new Set(
  (
    'a al algo algun alguna ante antes aqui asi aun cada como con contra cual cuales cuando de del desde donde el ella ellas ellos en entre era es esa ese eso esta este esto ' +
    'estos fue ha habia hace hacia han hasta hay la las le les lo los mas me mi mis mucho muy ni no nos o os otra otro para pero poco por porque pues que quien se sea ser si ' +
    'sin sobre solo son su sus tambien tan te ti tu tus un una unas uno unos y ya yo eh bueno vale osea digamos entonces claro tipo cosa cosas ' +
    'habla hablan hablar hablando hablamos hable dice dicen decir explica explican cuenta momento momentos parte partes trozo ' +
    'the a an and or but if of to in on at by for with from as is are was were be it its this that these those i you he she we they me my your our their his her them ' +
    'not no so just like what which who when where why how all any some about talk talks talking says said part parts moment moments'
  ).split(/\s+/),
);

/** Spanish/English question words (accented forms only for Spanish: "qué" asks, "que" doesn't). */
export const QUESTION_STARTS_ES = ['qué', 'cómo', 'cuándo', 'dónde', 'adónde', 'cuál', 'cuáles', 'cuánto', 'cuánta', 'cuántos', 'cuántas', 'quién', 'quiénes', 'por qué', 'para qué'];
export const QUESTION_STARTS_EN = [
  'what', 'how', 'why', 'when', 'where', 'which', 'who', 'whom', 'whose',
  'do you', 'did you', 'does it', 'are you', 'is it', 'is there', 'can you', 'could you', 'would you', 'will you', 'have you', 'should i', 'should we',
];

/** Interview prompts that ask without question marks ("Cuéntanos cómo empezaste"). Accent-free. */
export const PROMPT_STARTS = [
  'cuentame', 'cuentanos', 'cuentenos', 'explicame', 'explicanos', 'dime', 'dinos', 'me gustaria preguntarte', 'te queria preguntar', 'quiero preguntarte',
  'una pregunta', 'te pregunto', 'pregunta', 'tell me', 'tell us', 'explain', 'i want to ask', 'let me ask', 'my question',
];

/** Questions that don't ask anything worth a clip: tags ("¿no?") and fillers ("¿por qué?"). Accent-free. */
export const FILLER_QUESTIONS = new Set([
  'no', 'si', 'eh', 'verdad', 'vale', 'sabes', 'me explico', 'me entiendes', 'entiendes', 'no crees', 'cierto', 'ok', 'okay', 'vale no', 'no es asi',
  'que', 'como', 'por que', 'que tal', 'como estas', 'y tu', 'en serio', 'de verdad', 'no te parece', 'right', 'you know', 'really', 'why', 'what', 'ok so',
]);

/** Number words for the "Numbers" filter (digits always count). */
export const NUMBER_WORDS = new Set(
  (
    'cero dos tres cuatro cinco seis siete ocho nueve diez doce veinte treinta cuarenta cincuenta sesenta setenta ochenta noventa cien ciento ' +
    'doscientos trescientos cuatrocientos quinientos mil millon millones billon billones euros euro dolares dolar porcentaje % k ' +
    'hundred thousand million millions billion percent dollars'
  ).split(/\s+/),
);
