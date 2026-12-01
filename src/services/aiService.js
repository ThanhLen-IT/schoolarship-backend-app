const axios = require('axios');

function fallbackRecommend(userProfile, scholarships, limit = 5) {
  const keywords = [
    userProfile.major,
    userProfile.university,
    userProfile.study_level,
    userProfile.skills,
    userProfile.target_country
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .split(/[\s,;]+/)
    .filter(w => w.length > 2);

  const scored = scholarships.map(s => {
    const haystack = `${s.title || ''} ${s.description || ''} ${s.country || ''} ${s.study_level || ''} ${s.requirements || ''}`.toLowerCase();
    let matchCount = 0;
    const matchedTerms = [];

    for (const kw of keywords) {
      if (haystack.includes(kw)) {
        matchCount += 1;
        if (!matchedTerms.includes(kw)) matchedTerms.push(kw);
      }
    }

    const matchScore = Math.min(98, Math.max(55, 60 + matchCount * 8));
    return {
      scholarship_id: s.id,
      title: s.title,
      country: s.country || 'Quốc tế',
      deadline: s.deadline || null,
      match_score: matchScore,
      reason: matchedTerms.length
        ? `Phù hợp với hồ sơ của bạn nhờ các yếu tố liên quan đến: ${matchedTerms.slice(0, 4).join(', ')}.`
        : 'Học bổng đang mở nhận hồ sơ và phù hợp với bậc học hiện tại của bạn.',
      improvement_tip: 'Nên chuẩn bị sớm bài luận cá nhân (SOP) nêu rõ định hướng nghiên cứu và thành tích nổi bật.'
    };
  });

  return scored
    .sort((a, b) => b.match_score - a.match_score)
    .slice(0, limit);
}

async function generateScholarshipRecommendations(userProfile, scholarships, limit = 5) {
  if (!scholarships || scholarships.length === 0) return [];

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return fallbackRecommend(userProfile, scholarships, limit);
  }

  const compactScholarships = scholarships.slice(0, 25).map(s => ({
    id: s.id,
    title: s.title,
    country: s.country,
    study_level: s.study_level,
    deadline: s.deadline,
    summary: String(s.description || '').slice(0, 220)
  }));

  const prompt = `Bạn là chuyên gia tư vấn học bổng của hệ thống Scholarship Gateway.
Hãy phân tích hồ sơ sinh viên sau:
${JSON.stringify(userProfile)}

Và chọn ra tối đa ${limit} học bổng phù hợp nhất từ danh sách dưới đây:
${JSON.stringify(compactScholarships)}

YÊU CẦU BẮT BUỘC: Chỉ trả về duy nhất một mảng JSON hợp lệ (không markdown, không giải thích ngoài JSON), mỗi phần tử gồm các trường:
- "scholarship_id": số nguyên id của học bổng
- "match_score": số nguyên từ 60 đến 99 đánh giá độ phù hợp
- "reason": giải thích ngắn gọn bằng tiếng Việt (1-2 câu) vì sao học bổng này hợp với sinh viên
- "improvement_tip": 1 lời khuyên cụ thể bằng tiếng Việt giúp sinh viên tăng tỷ lệ đậu học bổng này.`;

  try {
    const response = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
      {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3 }
      },
      { timeout: 12000 }
    );

    const rawText = response.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleaned = rawText.replace(/```json|```/gi, '').trim();
    const parsed = JSON.parse(cleaned);

    if (!Array.isArray(parsed)) {
      return fallbackRecommend(userProfile, scholarships, limit);
    }

    const scholarshipMap = new Map(scholarships.map(s => [Number(s.id), s]));
    const results = [];

    for (const item of parsed) {
      const s = scholarshipMap.get(Number(item.scholarship_id));
      if (!s) continue;
      results.push({
        scholarship_id: s.id,
        title: s.title,
        country: s.country || 'Quốc tế',
        deadline: s.deadline || null,
        match_score: Math.min(99, Math.max(50, Number(item.match_score) || 75)),
        reason: String(item.reason || 'Phù hợp với định hướng học tập của bạn.'),
        improvement_tip: String(item.improvement_tip || 'Hoàn thiện hồ sơ và nộp trước hạn.')
      });
    }

    return results.length > 0
      ? results.slice(0, limit)
      : fallbackRecommend(userProfile, scholarships, limit);
  } catch (error) {
    console.warn('[AI Service] Chuyển sang chế độ Fallback:', error.message);
    return fallbackRecommend(userProfile, scholarships, limit);
  }
}

module.exports = { generateScholarshipRecommendations };