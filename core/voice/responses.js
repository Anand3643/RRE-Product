/**
 * RRE Tally — multilingual voice: short reply sentences per language.
 *
 * These are fixed phrases written for this assistant, not machine translation. The figures an answer contains are shown on
 * screen in the application's usual form; the reply sentence tells the user, in their language, what happened.
 * Phrases for languages other than English have not been reviewed by native speakers: treat them as a good first version.
 * A language without phrases falls back to English and the response says so.
 */
const { registry, split } = require('./lexicon');

const PHRASES = {
  en: { opening: 'Opening {target}.', answer: 'Here is what I found.', screen: 'Details are shown on screen.', notUnderstood: 'Sorry, I did not understand that. Please try again.', confirm: 'Please check what I heard, then confirm.', denied: 'Your role does not allow that.', clarify: 'Which voucher type do you mean?', unsupported: 'I recognised {script} text, but I cannot understand that language yet. Please use one of the supported languages.', fallback: 'Replying in English, because {language} replies are not available.' },
  ta: { opening: '{target} திறக்கிறேன்.', answer: 'இதோ முடிவு.', screen: 'விவரங்கள் திரையில் உள்ளன.', notUnderstood: 'மன்னிக்கவும், புரியவில்லை. மீண்டும் சொல்லுங்கள்.', confirm: 'நான் கேட்டதைச் சரிபார்த்து உறுதிப்படுத்துங்கள்.', denied: 'உங்கள் பங்குக்கு இது அனுமதிக்கப்படவில்லை.', clarify: 'எந்த வகை வவுச்சர்?' },
  hi: { opening: '{target} खोल रहा हूँ।', answer: 'यह रहा परिणाम।', screen: 'विवरण स्क्रीन पर दिखाए गए हैं।', notUnderstood: 'माफ़ कीजिए, मैं समझ नहीं पाया। कृपया दोबारा बोलें।', confirm: 'कृपया जो मैंने सुना उसे जाँचकर पुष्टि करें।', denied: 'आपकी भूमिका को इसकी अनुमति नहीं है।', clarify: 'कौन-सा वाउचर प्रकार?' },
  te: { opening: '{target} తెరుస్తున్నాను.', answer: 'ఇదిగో ఫలితం.', screen: 'వివరాలు స్క్రీన్‌పై ఉన్నాయి.', notUnderstood: 'క్షమించండి, నాకు అర్థం కాలేదు. దయచేసి మళ్లీ చెప్పండి.', confirm: 'నేను విన్నది సరిచూసి నిర్ధారించండి.', denied: 'మీ పాత్రకు ఇది అనుమతి లేదు.', clarify: 'ఏ రకమైన వోచర్?' },
  ml: { opening: '{target} തുറക്കുന്നു.', answer: 'ഇതാ ഫലം.', screen: 'വിവരങ്ങൾ സ്ക്രീനിൽ കാണിച്ചിരിക്കുന്നു.', notUnderstood: 'ക്ഷമിക്കണം, മനസ്സിലായില്ല. ദയവായി വീണ്ടും പറയൂ.', confirm: 'ഞാൻ കേട്ടത് പരിശോധിച്ച് സ്ഥിരീകരിക്കൂ.', denied: 'നിങ്ങളുടെ റോളിന് ഇതിന് അനുമതിയില്ല.', clarify: 'ഏത് തരം വൗച്ചർ?' },
  kn: { opening: '{target} ತೆರೆಯುತ್ತಿದ್ದೇನೆ.', answer: 'ಇಲ್ಲಿದೆ ಫಲಿತಾಂಶ.', screen: 'ವಿವರಗಳು ಪರದೆಯ ಮೇಲಿವೆ.', notUnderstood: 'ಕ್ಷಮಿಸಿ, ಅರ್ಥವಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮತ್ತೆ ಹೇಳಿ.', confirm: 'ನಾನು ಕೇಳಿದ್ದನ್ನು ಪರಿಶೀಲಿಸಿ ದೃಢೀಕರಿಸಿ.', denied: 'ನಿಮ್ಮ ಪಾತ್ರಕ್ಕೆ ಇದಕ್ಕೆ ಅನುಮತಿ ಇಲ್ಲ.', clarify: 'ಯಾವ ಬಗೆಯ ವೋಚರ್?' },
  bn: { opening: '{target} খুলছি।', answer: 'এই যে ফলাফল।', screen: 'বিস্তারিত স্ক্রিনে দেখানো হয়েছে।', notUnderstood: 'দুঃখিত, বুঝতে পারিনি। অনুগ্রহ করে আবার বলুন।', confirm: 'আমি যা শুনেছি তা যাচাই করে নিশ্চিত করুন।', denied: 'আপনার ভূমিকায় এটির অনুমতি নেই।', clarify: 'কোন ধরনের ভাউচার?' },
  mr: { opening: '{target} उघडत आहे.', answer: 'हा घ्या निकाल.', screen: 'तपशील स्क्रीनवर दाखवले आहेत.', notUnderstood: 'क्षमस्व, मला समजले नाही. कृपया पुन्हा सांगा.', confirm: 'मी जे ऐकले ते तपासून खात्री करा.', denied: 'तुमच्या भूमिकेला याची परवानगी नाही.', clarify: 'कोणत्या प्रकारचे व्हाउचर?' },
  gu: { opening: '{target} ખોલી રહ્યો છું.', answer: 'આ રહ્યું પરિણામ.', screen: 'વિગતો સ્ક્રીન પર બતાવી છે.', notUnderstood: 'માફ કરશો, હું સમજી શક્યો નથી. કૃપા કરીને ફરી કહો.', confirm: 'મેં જે સાંભળ્યું તે તપાસીને પુષ્ટિ કરો.', denied: 'તમારી ભૂમિકાને આની પરવાનગી નથી.', clarify: 'કયા પ્રકારનું વાઉચર?' },
  pa: { opening: '{target} ਖੋਲ੍ਹ ਰਿਹਾ ਹਾਂ।', answer: 'ਇਹ ਰਿਹਾ ਨਤੀਜਾ।', screen: 'ਵੇਰਵੇ ਸਕਰੀਨ \'ਤੇ ਦਿਖਾਏ ਗਏ ਹਨ।', notUnderstood: 'ਮਾਫ਼ ਕਰਨਾ, ਮੈਨੂੰ ਸਮਝ ਨਹੀਂ ਆਇਆ। ਕਿਰਪਾ ਕਰਕੇ ਦੁਬਾਰਾ ਬੋਲੋ।', confirm: 'ਜੋ ਮੈਂ ਸੁਣਿਆ ਉਸਨੂੰ ਜਾਂਚ ਕੇ ਪੁਸ਼ਟੀ ਕਰੋ।', denied: 'ਤੁਹਾਡੀ ਭੂਮਿਕਾ ਨੂੰ ਇਸਦੀ ਇਜਾਜ਼ਤ ਨਹੀਂ ਹੈ।', clarify: 'ਕਿਹੜੀ ਕਿਸਮ ਦਾ ਵਾਊਚਰ?' },
  ur: { opening: '{target} کھول رہا ہوں۔', answer: 'یہ رہا نتیجہ۔', screen: 'تفصیلات اسکرین پر دکھائی گئی ہیں۔', notUnderstood: 'معاف کیجیے، میں سمجھ نہیں سکا۔ براہِ کرم دوبارہ بولیں۔', confirm: 'جو میں نے سنا اسے جانچ کر تصدیق کریں۔', denied: 'آپ کے کردار کو اس کی اجازت نہیں ہے۔', clarify: 'کون سی قسم کا واؤچر؟' },
  ar: { opening: 'جارٍ فتح {target}.', answer: 'إليك النتيجة.', screen: 'التفاصيل معروضة على الشاشة.', notUnderstood: 'عذرًا، لم أفهم. يرجى المحاولة مرة أخرى.', confirm: 'يرجى مراجعة ما سمعته ثم التأكيد.', denied: 'صلاحيات دورك لا تسمح بذلك.', clarify: 'أي نوع من السندات تقصد؟' },
  fr: { opening: 'J\'ouvre {target}.', answer: 'Voici le résultat.', screen: 'Les détails sont affichés à l\'écran.', notUnderstood: 'Désolé, je n\'ai pas compris. Veuillez réessayer.', confirm: 'Vérifiez ce que j\'ai entendu, puis confirmez.', denied: 'Votre rôle ne permet pas cela.', clarify: 'Quel type de pièce ?' },
  de: { opening: 'Ich öffne {target}.', answer: 'Hier ist das Ergebnis.', screen: 'Die Details sind auf dem Bildschirm zu sehen.', notUnderstood: 'Entschuldigung, das habe ich nicht verstanden. Bitte versuchen Sie es erneut.', confirm: 'Bitte prüfen Sie, was ich gehört habe, und bestätigen Sie.', denied: 'Ihre Rolle erlaubt das nicht.', clarify: 'Welche Belegart meinen Sie?' },
  es: { opening: 'Abriendo {target}.', answer: 'Aquí está el resultado.', screen: 'Los detalles se muestran en pantalla.', notUnderstood: 'Lo siento, no entendí. Inténtalo de nuevo.', confirm: 'Revisa lo que escuché y confirma.', denied: 'Tu rol no permite eso.', clarify: '¿Qué tipo de comprobante?' },
  zh: { opening: '正在打开{target}。', answer: '结果如下。', screen: '详细信息显示在屏幕上。', notUnderstood: '抱歉，我没听懂，请再说一遍。', confirm: '请检查我听到的内容，然后确认。', denied: '您的角色没有此权限。', clarify: '请问是哪种凭证？' },
  ja: { opening: '{target}を開きます。', answer: '結果はこちらです。', screen: '詳細は画面に表示されています。', notUnderstood: 'すみません、聞き取れませんでした。もう一度お願いします。', confirm: '聞き取った内容を確認してから実行してください。', denied: 'あなたの権限ではできません。', clarify: 'どの伝票の種類ですか？' },
  ko: { opening: '{target}을(를) 엽니다.', answer: '결과는 다음과 같습니다.', screen: '자세한 내용은 화면에 표시됩니다.', notUnderstood: '죄송합니다, 이해하지 못했습니다. 다시 말씀해 주세요.', confirm: '제가 들은 내용을 확인한 뒤 확정해 주세요.', denied: '현재 역할로는 허용되지 않습니다.', clarify: '어떤 전표 유형인가요?' }
};

// voice transactions and the second set of answers (same caveat: not yet reviewed by native speakers)
const MORE_PHRASES = {
  en: { prepared: 'Please check the entry, then confirm to save it.', needDetails: 'I need one more detail.', saved: 'Saved {voucher}.', notAvailable: 'That is not available in RRE.', lowConfidence: 'I am not sure I heard that correctly. Please check the text or say it again.', history: 'Opening the account of {name}.', calculator: 'There is no separate GST calculator; opening the Calculator.', exists: 'That ledger already exists.' },
  hi: { prepared: 'प्रविष्टि जाँच लें, फिर सहेजने के लिए पुष्टि करें।', needDetails: 'मुझे एक और जानकारी चाहिए।', saved: '{voucher} सहेज दिया गया।', notAvailable: 'यह RRE में उपलब्ध नहीं है।', lowConfidence: 'मुझे यकीन नहीं कि मैंने सही सुना। कृपया पाठ जाँचें या फिर से बोलें।', history: '{name} का खाता खोल रहा हूँ।' },
  ta: { prepared: 'பதிவைச் சரிபார்த்து, சேமிக்க உறுதிப்படுத்தவும்.', needDetails: 'இன்னும் ஒரு விவரம் தேவை.', saved: '{voucher} சேமிக்கப்பட்டது.', notAvailable: 'இது RRE-இல் இல்லை.', lowConfidence: 'சரியாகக் கேட்டேனா என்று உறுதியில்லை. உரையைச் சரிபார்க்கவும் அல்லது மீண்டும் சொல்லவும்.', history: '{name} கணக்கைத் திறக்கிறேன்.' },
  te: { prepared: 'ఎంట్రీని తనిఖీ చేసి, సేవ్ చేయడానికి నిర్ధారించండి.', needDetails: 'నాకు మరో వివరం కావాలి.', saved: '{voucher} సేవ్ అయింది.', notAvailable: 'ఇది RREలో అందుబాటులో లేదు.', lowConfidence: 'నేను సరిగ్గా విన్నానో లేదో తెలియదు. దయచేసి పాఠ్యాన్ని తనిఖీ చేయండి లేదా మళ్లీ చెప్పండి.' },
  ml: { prepared: 'എൻട്രി പരിശോധിച്ച്, സേവ് ചെയ്യാൻ സ്ഥിരീകരിക്കുക.', needDetails: 'ഒരു വിവരം കൂടി വേണം.', saved: '{voucher} സേവ് ചെയ്തു.', notAvailable: 'ഇത് RRE-ൽ ലഭ്യമല്ല.', lowConfidence: 'ശരിയായി കേട്ടോ എന്ന് ഉറപ്പില്ല. ദയവായി വാചകം പരിശോധിക്കുക അല്ലെങ്കിൽ വീണ്ടും പറയുക.' },
  kn: { prepared: 'ನಮೂದನ್ನು ಪರಿಶೀಲಿಸಿ, ಉಳಿಸಲು ದೃಢೀಕರಿಸಿ.', needDetails: 'ಇನ್ನೊಂದು ವಿವರ ಬೇಕು.', saved: '{voucher} ಉಳಿಸಲಾಗಿದೆ.', notAvailable: 'ಇದು RRE ನಲ್ಲಿ ಲಭ್ಯವಿಲ್ಲ.', lowConfidence: 'ಸರಿಯಾಗಿ ಕೇಳಿದೆನೋ ಖಚಿತವಿಲ್ಲ. ದಯವಿಟ್ಟು ಪಠ್ಯವನ್ನು ಪರಿಶೀಲಿಸಿ ಅಥವಾ ಮತ್ತೆ ಹೇಳಿ.' },
  ar: { prepared: 'راجع القيد ثم أكّد للحفظ.', needDetails: 'أحتاج إلى معلومة أخرى.', saved: 'تم حفظ {voucher}.', notAvailable: 'هذا غير متوفر في RRE.', lowConfidence: 'لست متأكدًا أنني سمعت ذلك بشكل صحيح. يرجى مراجعة النص أو إعادة القول.', history: 'جارٍ فتح حساب {name}.' }
};
for (const [code, p] of Object.entries(MORE_PHRASES)) if (PHRASES[code]) Object.assign(PHRASES[code], p);

// returns, and phrases that were still English-only for some languages (same caveat: not yet reviewed by native speakers)
const RETURN_PHRASES = {
  en: { clarifyReturn: 'Is it a sales return (credit note) or a purchase return (debit note)?' },
  hi: { clarifyReturn: 'यह बिक्री वापसी (क्रेडिट नोट) है या खरीद वापसी (डेबिट नोट)?', exists: 'यह खाता पहले से मौजूद है।' },
  ta: { clarifyReturn: 'இது விற்பனை திருப்பம் (கிரெடிட் நோட்) அல்லது கொள்முதல் திருப்பம் (டெபிட் நோட்)?', exists: 'இந்தக் கணக்கு ஏற்கனவே உள்ளது.' },
  te: { clarifyReturn: 'ఇది అమ్మకాల వాపసు (క్రెడిట్ నోట్) లేదా కొనుగోలు వాపసు (డెబిట్ నోట్)?', history: '{name} ఖాతాను తెరుస్తున్నాను.' },
  ml: { clarifyReturn: 'ഇത് വിൽപ്പന റിട്ടേൺ (ക്രെഡിറ്റ് നോട്ട്) ആണോ വാങ്ങൽ റിട്ടേൺ (ഡെബിറ്റ് നോട്ട്) ആണോ?', history: '{name} അക്കൗണ്ട് തുറക്കുന്നു.' },
  kn: { clarifyReturn: 'ಇದು ಮಾರಾಟ ವಾಪಸ್ (ಕ್ರೆಡಿಟ್ ನೋಟ್) ಅಥವಾ ಖರೀದಿ ವಾಪಸ್ (ಡೆಬಿಟ್ ನೋಟ್)?', history: '{name} ಖಾತೆಯನ್ನು ತೆರೆಯುತ್ತಿದ್ದೇನೆ.' },
  ar: { clarifyReturn: 'هل هو مرتجع مبيعات (إشعار دائن) أم مرتجع مشتريات (إشعار مدين)؟', exists: 'هذا الحساب موجود بالفعل.', calculator: 'لا توجد حاسبة ضريبة منفصلة؛ جارٍ فتح الآلة الحاسبة.' }
};
for (const [code, p] of Object.entries(RETURN_PHRASES)) if (PHRASES[code]) Object.assign(PHRASES[code], p);

// every user: module limits, search, and the customer portal (same caveat: not yet reviewed by native speakers)
const USER_PHRASES = {
  en: { deniedModule: 'Your account does not include {module}. Ask your administrator if you need it.', found: 'I found {count}. They are listed on screen.', notFound: 'I could not find anyone by that name. Please say the name again.', portalOnly: 'That is not available in your customer account. You can ask about your orders, packages, invoices, quotations, payments and products.', none: 'There is nothing to show yet.' },
  hi: { deniedModule: 'आपके खाते में {module} शामिल नहीं है। ज़रूरत हो तो अपने व्यवस्थापक से पूछें।', found: '{count} मिले। वे स्क्रीन पर दिखाए गए हैं।', notFound: 'उस नाम से कोई नहीं मिला। कृपया नाम फिर से बोलें।', portalOnly: 'यह आपके ग्राहक खाते में उपलब्ध नहीं है। आप अपने ऑर्डर, पैकेज, बिल, कोटेशन, भुगतान और उत्पादों के बारे में पूछ सकते हैं।', none: 'अभी दिखाने के लिए कुछ नहीं है।' },
  ta: { deniedModule: 'உங்கள் கணக்கில் {module} இல்லை. தேவைப்பட்டால் நிர்வாகியிடம் கேளுங்கள்.', found: '{count} கிடைத்தன. அவை திரையில் உள்ளன.', notFound: 'அந்தப் பெயரில் யாரும் இல்லை. பெயரை மீண்டும் சொல்லுங்கள்.', portalOnly: 'இது உங்கள் வாடிக்கையாளர் கணக்கில் இல்லை. உங்கள் ஆர்டர்கள், பார்சல்கள், பில்கள், கொட்டேஷன்கள், கட்டணங்கள், பொருட்கள் பற்றிக் கேட்கலாம்.', none: 'இப்போது காட்ட எதுவும் இல்லை.' },
  te: { deniedModule: 'మీ ఖాతాలో {module} లేదు. అవసరమైతే మీ నిర్వాహకుడిని అడగండి.', found: '{count} దొరికాయి. అవి స్క్రీన్‌పై ఉన్నాయి.', notFound: 'ఆ పేరుతో ఎవరూ దొరకలేదు. దయచేసి పేరు మళ్లీ చెప్పండి.', portalOnly: 'ఇది మీ కస్టమర్ ఖాతాలో అందుబాటులో లేదు.', none: 'ప్రస్తుతం చూపడానికి ఏమీ లేదు.' },
  ml: { deniedModule: 'നിങ്ങളുടെ അക്കൗണ്ടിൽ {module} ഇല്ല. ആവശ്യമെങ്കിൽ അഡ്മിനിസ്ട്രേറ്ററോട് ചോദിക്കുക.', found: '{count} കണ്ടെത്തി. അവ സ്ക്രീനിൽ ഉണ്ട്.', notFound: 'ആ പേരിൽ ആരെയും കണ്ടെത്തിയില്ല. പേര് വീണ്ടും പറയൂ.', portalOnly: 'ഇത് നിങ്ങളുടെ ഉപഭോക്തൃ അക്കൗണ്ടിൽ ലഭ്യമല്ല.', none: 'ഇപ്പോൾ കാണിക്കാൻ ഒന്നുമില്ല.' },
  kn: { deniedModule: 'ನಿಮ್ಮ ಖಾತೆಯಲ್ಲಿ {module} ಇಲ್ಲ. ಅಗತ್ಯವಿದ್ದರೆ ನಿರ್ವಾಹಕರನ್ನು ಕೇಳಿ.', found: '{count} ಸಿಕ್ಕಿವೆ. ಅವು ಪರದೆಯ ಮೇಲಿವೆ.', notFound: 'ಆ ಹೆಸರಿನಲ್ಲಿ ಯಾರೂ ಸಿಗಲಿಲ್ಲ. ಹೆಸರನ್ನು ಮತ್ತೆ ಹೇಳಿ.', portalOnly: 'ಇದು ನಿಮ್ಮ ಗ್ರಾಹಕ ಖಾತೆಯಲ್ಲಿ ಲಭ್ಯವಿಲ್ಲ.', none: 'ಈಗ ತೋರಿಸಲು ಏನೂ ಇಲ್ಲ.' },
  ar: { deniedModule: 'حسابك لا يشمل {module}. اطلب ذلك من المسؤول إذا احتجت إليه.', found: 'وجدت {count}. القائمة معروضة على الشاشة.', notFound: 'لم أجد أحدًا بهذا الاسم. يرجى قول الاسم مرة أخرى.', portalOnly: 'هذا غير متاح في حساب العميل. يمكنك السؤال عن طلباتك وشحناتك وفواتيرك وعروض الأسعار والمدفوعات والمنتجات.', none: 'لا يوجد شيء لعرضه بعد.' }
};
for (const [code, p] of Object.entries(USER_PHRASES)) if (PHRASES[code]) Object.assign(PHRASES[code], p);

// Display names for places the assistant opens that have no word in the lexicon
const TITLE_NAMES = { 'Day Book': 'Day Book', 'Bills Outstandings': 'Bills Outstandings', 'Profit & Loss A/c': 'Profit & Loss A/c', 'Live Business Dashboard': 'Dashboard', 'Chart of Accounts': 'Chart of Accounts' };

/** Name of the thing being opened, in the reply language when the lexicon has a word for it. */
function targetName(intent, lang) {
  const byLang = registry.terms[intent.concept] && registry.terms[intent.concept][lang];
  const first = byLang ? split(byLang)[0] : null;
  const fallback = TITLE_NAMES[intent.title] || intent.title || intent.voucherType || '';
  if (!first) return fallback;
  if (intent.kind === 'create_voucher') return lang === 'en' ? fallback : first;
  return first;
}

/** Picks the reply language. `preferred` ('auto' or a code) wins when we have phrases for it. Always says when it had to fall back. */
function pickLanguage(detected, preferred) {
  const want = preferred && preferred !== 'auto' ? preferred : detected;
  if (want && PHRASES[want]) return { code: want, fellBackFrom: null };
  return { code: 'en', fellBackFrom: want || null };
}

function phrase(lang, key, vars = {}) {
  const t = (PHRASES[lang] && PHRASES[lang][key]) || PHRASES.en[key] || '';
  return t.replace(/\{(\w+)\}/g, (m, k) => (vars[k] == null ? m : vars[k]));
}

const supportedReplyLanguages = () => Object.keys(PHRASES).filter((c) => registry.languages[c]);

module.exports = { phrase, pickLanguage, targetName, supportedReplyLanguages, PHRASES };
