export function obviouslyNoSearch(text: string): boolean {
  const s = (text || "").trim().replace(/[\s。.!！?？~～、,，]+$/g, "");
  if (!s) return true;
  if (s.length > 8) return false;
  return /^(你好|您好|哈喽|hi|hello|嗨|早|早安|早上好|中午好|下午好|晚上好|晚安啦?|在吗|在不在|在么|在嘛)$/i.test(s)
    || /^(好|好的|好滴|好呀|行|行吧|行吧好|嗯+|哦+|噢+|额+|ok+|okay|收到|知道了|懂了|明白了?|没事|没问题|可以的?|对|对的|是的|没有|不是|不用|算了|嗯呐)$/i.test(s)
    || /^(哈+|呵+|嘿+|嘻+|笑死|草|绝了|牛|牛逼|厉害|可爱|乖|抱抱|摸摸|亲亲|拜拜|再见|走了|我走了|我走啦|睡了|睡觉|去睡了|晚安)$/i.test(s);
}
